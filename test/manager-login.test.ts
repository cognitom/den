// manager のテスト: Claude のサインインの期限（#1407）。下ごしらえは manager-harness.ts。
import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { LOGIN_CHECK_MS, loginStage, parseLoginStatus } from "../src/state/login-expiry.ts";
import type { Manager } from "../src/manager.ts";
import type { Question } from "../src/state/questions.ts";
import { printedUrl } from "../src/claude/signin.ts";
import { SUPPORT_ID } from "../src/config/support.ts";
import { callTool, MCP_TOOLS } from "../src/mcp/tools.ts";
import { day, h, manager, profileDir, repo, useManagerHarness } from "./manager-harness.ts";

useManagerHarness();

const DAY = 24 * 3600_000;

/** `claude auth status --json` の答えの形（v2.1.353）。サインイン中は期限の日時、一度もサインインしていなければ `loggedIn: false` と null。 */
const signedIn = (at: number) => ({ loggedIn: true, authMethod: "claude.ai", loginExpiresAt: new Date(at).toISOString() });
const signedOut = { loggedIn: false, authMethod: "none", loginExpiresAt: null };

/** 見回りして、見回りの外で走らせたサインインの期限の見回りを待つ。次の見回りで読み直すよう、読み直す間だけ時計を進める。 */
const loginTick = async (den: Manager) => {
  await den.tick();
  await (den as unknown as { tickDesk: { loginRun: Promise<void> | null } }).tickDesk.loginRun;
  h.clock += LOGIN_CHECK_MS;
};
/** サポートの連絡（答えを待つものと、取り下げたもの）。 */
const notices = async (den: Manager) =>
  ((await den.questionDesk.listQuestions(null)).personas.find((row) => row.id === SUPPORT_ID)?.questions ?? []).map((question: Question) => ({ text: question.text, state: question.state }));
const waiting = async (den: Manager) => (await notices(den)).filter((row) => row.state === "waiting");
const waitingIds = async (den: Manager) =>
  ((await den.questionDesk.listQuestions(null)).personas.find((row) => row.id === SUPPORT_ID)?.questions ?? []).filter((question) => question.state === "waiting").map((question) => question.id);
const localTime = (at: number) => {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const soonText = (dir: string, at: number) => `Claude のサインイン（${dir}）が ${localTime(at)} に切れます。`;
const expiredText = (dir: string) => `Claude のサインイン（${dir}）が切れました。`;

test("auth status の答え: ISO の日時と数（秒・ミリ秒）の期限を読み、JSON でなければ読まない。切れていれば expired、3 日を切ったら soon", () => {
  const at = Date.parse("2027-01-19T20:08:52.102Z");
  const out = (value: unknown, code = 0) => ({ code, stdout: JSON.stringify(value), stderr: "" });
  expect(parseLoginStatus(out(signedIn(at)))).toEqual({ loggedIn: true, expiresAt: at });
  expect(parseLoginStatus(out({ loggedIn: true, loginExpiresAt: at / 1000 }))).toEqual({ loggedIn: true, expiresAt: at });
  expect(parseLoginStatus(out({ loggedIn: true, loginExpiresAt: at }))).toEqual({ loggedIn: true, expiresAt: at });
  expect(parseLoginStatus(out(signedOut, 1))).toEqual({ loggedIn: false, expiresAt: null });
  expect(parseLoginStatus({ code: 124, stdout: "", stderr: "時間切れ" })).toBeNull();
  expect(parseLoginStatus({ code: 0, stdout: "Logged in", stderr: "" })).toBeNull();
  expect(loginStage({ loggedIn: true, expiresAt: null }, at)).toBeNull();
  expect(loginStage({ loggedIn: true, expiresAt: at + 3 * DAY + 1 }, at)).toBeNull();
  expect(loginStage({ loggedIn: true, expiresAt: at + 3 * DAY }, at)).toBe("soon");
  expect(loginStage({ loggedIn: true, expiresAt: at }, at)).toBe("expired");
  expect(loginStage({ loggedIn: false, expiresAt: null }, at)).toBe("expired");
  expect(loginStage({ loggedIn: false, expiresAt: at + DAY }, at)).toBe("expired");
});

test("期限が 3 日を切ったプロファイルを、サポートの名前のアカウントの通知で 1 回だけ知らせ（Web Push でも届き、押すと「サインイン」の画面を開く）、期限が延びたら取り下げる", async () => {
  h.support = { dir: join(h.dir, "config") };
  h.clock = day(0, 9);
  const den = await manager([repo("a"), repo("b", "acme")]);
  await callTool(den, "panel", "set_push", { subscription: { endpoint: "https://push.example.test/n", keys: { p256dh: "B", auth: "A" } }, kinds: ["account"] });
  const acme = profileDir("acme");
  // 期限が先なら知らせない
  h.authStatus[acme] = signedIn(day(10, 9));
  await loginTick(den);
  expect(h.authCalls).toEqual([undefined, acme]);
  expect(await notices(den)).toEqual([]);
  // 3 日を切ったら知らせる
  const ends = day(3, 8);
  h.authStatus[acme] = signedIn(ends);
  await loginTick(den);
  expect(await notices(den)).toEqual([{ text: soonText(acme, ends), state: "waiting" }]);
  // 種類はアカウントで、コンソールにはサインインし直すプロファイルを添える
  const listed = (await den.questionDesk.listQuestions(null)).personas.find((row) => row.id === SUPPORT_ID)!.questions[0]!;
  expect({ kind: listed.kind, profile: listed.profile }).toEqual({ kind: "account", profile: acme });
  await new Promise((r) => setTimeout(r, 0));
  expect(h.pushSent.map((sent) => sent.payload)).toEqual([expect.objectContaining({ title: "🛟 サポート", body: soonText(acme, ends), url: `/?signin=${encodeURIComponent(acme)}` })]);
  // 入り直すまで重ねない。片付けた後も、起動し直した後も
  await loginTick(den);
  expect(await notices(den)).toHaveLength(1);
  await den.questionDesk.dismissQuestion((await waitingIds(den))[0]!);
  const again = await manager([repo("a"), repo("b", "acme")]);
  await loginTick(again);
  expect(await waiting(again)).toEqual([]);
  expect(h.pushSent).toHaveLength(1);
  // 入り直したら印を消し、また 3 日を切ったら知らせ、延びたら答えを待つ連絡を取り下げる
  h.authStatus[acme] = signedIn(day(60, 9));
  await loginTick(again);
  h.authStatus[acme] = signedIn(h.clock + DAY);
  await loginTick(again);
  expect(await waiting(again)).toHaveLength(1);
  h.authStatus[acme] = signedIn(day(90, 9));
  await loginTick(again);
  expect(await waiting(again)).toEqual([]);
  // 読み直す間が来るまでは読まない
  h.clock -= LOGIN_CHECK_MS / 2;
  const calls = h.authCalls.length;
  await loginTick(again);
  expect(h.authCalls.length).toBe(calls);
});

test("もうすぐ切れると知らせた後に切れたら、もう 1 回知らせる。片付けた後でも知らせ、答えを待つ前の連絡は取り下げる", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a"), repo("b", "acme"), repo("c", "zeta")]);
  const acme = profileDir("acme");
  const zeta = profileDir("zeta");
  const ends = h.clock + DAY;
  h.authStatus[acme] = signedIn(ends);
  h.authStatus[zeta] = signedIn(ends);
  await loginTick(den);
  expect((await waiting(den)).map((row) => row.text)).toEqual([soonText(acme, ends), soonText(zeta, ends)]);
  // acme は片付け、zeta は残したまま、どちらも切れる
  await den.questionDesk.dismissQuestion((await waitingIds(den))[0]!);
  h.clock = ends + 1;
  await loginTick(den);
  expect((await waiting(den)).map((row) => row.text)).toEqual([expiredText(acme), expiredText(zeta)]);
  expect(await notices(den)).toContainEqual({ text: soonText(zeta, ends), state: "withdrawn" });
  // 切れたままなら重ねない
  await loginTick(den);
  expect(await waiting(den)).toHaveLength(2);
  // 切れた後に入り直したら取り下げる
  h.authStatus[acme] = signedIn(h.clock + 30 * DAY);
  await loginTick(den);
  expect((await waiting(den)).map((row) => row.text)).toEqual([expiredText(zeta)]);
});

test("入り直したかは期限で見分ける。入り直した直後も期限が 3 日以内なら、古い連絡を取り下げて新しい期限で知らせ直す", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a"), repo("b", "acme")]);
  const acme = profileDir("acme");
  // 切れたと知らせた後に入り直したが、新しい期限も 3 日以内
  h.authStatus[acme] = signedOut;
  await loginTick(den);
  expect(await waiting(den)).toEqual([{ text: expiredText(acme), state: "waiting" }]);
  const first = h.clock + 2 * DAY;
  h.authStatus[acme] = signedIn(first);
  await loginTick(den);
  expect(await waiting(den)).toEqual([{ text: soonText(acme, first), state: "waiting" }]);
  expect(await notices(den)).toContainEqual({ text: expiredText(acme), state: "withdrawn" });
  // もうすぐ切れると知らせた後に入り直し、また 3 日以内の期限になった（片付けた後でも知らせる）
  await den.questionDesk.dismissQuestion((await waitingIds(den))[0]!);
  const second = h.clock + DAY;
  h.authStatus[acme] = signedIn(second);
  await loginTick(den);
  expect(await waiting(den)).toEqual([{ text: soonText(acme, second), state: "waiting" }]);
  // 同じ期限なら重ねない
  await loginTick(den);
  expect(await waiting(den)).toHaveLength(1);
});

test("期限のないまま切れたと知らせた後、期限を返さない形でサインイン中になったら、入り直したとみなして取り下げる", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a"), repo("b", "acme")]);
  const acme = profileDir("acme");
  h.authStatus[acme] = signedOut;
  await loginTick(den);
  expect(await waiting(den)).toEqual([{ text: expiredText(acme), state: "waiting" }]);
  h.authStatus[acme] = { loggedIn: true, authMethod: "claude.ai", loginExpiresAt: null };
  await loginTick(den);
  expect(await notices(den)).toEqual([{ text: expiredText(acme), state: "withdrawn" }]);
  // 記録も消したので、また切れたら知らせる
  h.authStatus[acme] = signedOut;
  await loginTick(den);
  expect(await waiting(den)).toEqual([{ text: expiredText(acme), state: "waiting" }]);
});

test("すでに切れている既定のプロファイルも同じ形で知らせる。既定のプロファイルには CLAUDE_CONFIG_DIR を渡さない。loggedIn が false なら期限があっても「切れました」", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a")]);
  h.authStatus.default = { ...signedIn(h.clock + DAY), loggedIn: false };
  await loginTick(den);
  expect(await notices(den)).toEqual([{ text: expiredText(profileDir(null)), state: "waiting" }]);
  await loginTick(den);
  expect(await notices(den)).toHaveLength(1);
  h.authStatus.default = signedIn(h.clock + 30 * DAY);
  await loginTick(den);
  expect(await notices(den)).toEqual([expect.objectContaining({ state: "withdrawn" })]);
});

/** `xdg-open` で開こうとする承認の画面のアドレス。`redirect_uri` は `claude` の localhost の受け口。 */
const AUTH_URL = "https://claude.ai/oauth/authorize?code=true&client_id=c1&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&state=St4te-abcdefgh";
/** 標準出力に出す承認の画面のアドレス（承認の後にコードを出す）。 */
const PRINTED_URL = "https://claude.ai/oauth/authorize?code=true&client_id=c1&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=St4te-abcdefgh";
const CODE = "a1b2C3d4e5F6g7h8#9i0J1k2L3m4";
/** 本物（v2.1.353）の標準出力の形。アドレスの行は OSC 8 のリンクと色のエスケープで包む。 */
const loginOutput = (url: string) => `Opening browser to sign in…\nIf the browser didn't open, visit:\n\x1b]8;;${url}\x1b\\\x1b[36m${url}\x1b[39m\x1b]8;;\x1b\\\n\nPaste code here if prompted > `;

test("claude auth login の標準出力から、OSC 8 と色のエスケープを外して「If the browser didn't open, visit:」の次の行のアドレスを読む。改行まで出ていないアドレスは読まない", () => {
  expect(printedUrl(loginOutput(PRINTED_URL))).toBe(PRINTED_URL);
  expect(printedUrl("Opening browser to sign in…\n")).toBeNull();
  expect(printedUrl(`If the browser didn't open, visit:\n${PRINTED_URL.slice(0, 40)}`)).toBeNull();
  expect(printedUrl("If the browser didn't open, visit:\nあとで\n")).toBeNull();
});

/**
 * 偽の `claude auth login`。本物と同じく、起動したら渡された PATH にある `xdg-open`（den が置いた代わり）を localhost へ戻る承認の画面のアドレスで呼び、
 * 標準出力にもう 1 つのアドレスを出す。標準入力に書いたものを残し、`exit` で終わらせる。`claude` の受け口へ回した GET も残す。
 */
function fakeLogin() {
  const runs: Array<{ env: Record<string, string | undefined>; written: string[]; exit: (code: number) => void; killed: boolean }> = [];
  const fetched: string[] = [];
  h.signin = {
    spawn: (env) => {
      let exit!: (code: number) => void;
      const exited = new Promise<number>((resolve) => (exit = resolve));
      const run = { env, written: [] as string[], exit, killed: false };
      runs.push(run);
      let out = "";
      void Bun.spawn(["xdg-open", AUTH_URL], { env: { PATH: env.PATH } }).exited.then(() => (out = loginOutput(PRINTED_URL)));
      return {
        write: (text) => run.written.push(text),
        exited,
        kill: () => {
          run.killed = true;
          exit(143);
        },
        output: () => out,
      };
    },
    fetch: async (url) => {
      fetched.push(url);
      return 302;
    },
    tmp: h.dir,
    // DISPLAY のない den で、claude に xdg-open を呼ばせるよう :0 を足すか（手元の DISPLAY に左右されない）
    env: { ...process.env, DISPLAY: undefined, BROWSER: "x" },
  };
  return { runs, fetched };
}
const signin = (den: Manager, tool: string, input: Record<string, unknown>) => callTool(den, "panel", tool, input) as Promise<Record<string, unknown>>;
/** サインインの様子が `state` になるまで待つ。 */
async function signinAt(den: Manager, profile: string, state: string) {
  for (let i = 0; i < 200; i++) {
    const got = await signin(den, "get_signin", { profile });
    if (got.state === state) return got;
    await Bun.sleep(10);
  }
  throw new Error(`サインインが ${state} にならない: ${JSON.stringify(await signin(den, "get_signin", { profile }))}`);
}
/** 答えを待つサポートの通知がなくなるまで待つ（済んだ後の読み直しは待たずに走る）。 */
async function cleared(den: Manager) {
  for (let i = 0; i < 200 && (await waiting(den)).length > 0; i++) await Bun.sleep(10);
  return waiting(den);
}

test("サインインし直す（貼り付けの道）: 画面の操作で claude auth login を 1 つだけ走らせ、標準出力の承認の画面のアドレスを渡し、コードの形のものだけを標準入力に渡す。済んだら新しい期限を返し、通知を取り下げ、しばらくしたら始めの形に戻す", async () => {
  h.support = { dir: join(h.dir, "config") };
  const login = fakeLogin();
  h.signin!.keep = 300;
  const den = await manager([repo("a"), repo("b", "acme")]);
  const acme = profileDir("acme");
  h.authStatus[acme] = signedOut;
  await loginTick(den);
  expect(await waiting(den)).toEqual([{ text: expiredText(acme), state: "waiting" }]);
  // 始める前は idle で、知らせている段階を添える
  expect(await signin(den, "get_signin", { profile: acme })).toEqual({ profile: acme, state: "idle", url: null, local_url: null, expires_at: null, error: null, stage: "expired", stage_expires_at: null });
  // 重ねて始めても、claude は 1 つだけ走らせる
  const started = await Promise.all([signin(den, "start_signin", { profile: acme }), signin(den, "start_signin", { profile: acme })]);
  expect(started.map((s) => s.state)).toEqual(["starting", "starting"]);
  // 画面に渡すのは標準出力のアドレス（承認の後にコードを出す）
  // den のアプリには、代わりの xdg-open で受けた localhost へ戻るアドレスを渡す
  const waitingView = await signinAt(den, acme, "waiting");
  expect({ url: waitingView.url, local_url: waitingView.local_url }).toEqual({ url: PRINTED_URL, local_url: AUTH_URL });
  // そのプロファイルの CLAUDE_CONFIG_DIR で走らせ、BROWSER は渡さない。走っている間に始め直しても重ねない
  expect(login.runs).toHaveLength(1);
  expect({ dir: login.runs[0]!.env.CLAUDE_CONFIG_DIR, browser: "BROWSER" in login.runs[0]!.env, display: login.runs[0]!.env.DISPLAY }).toEqual({ dir: acme, browser: false, display: ":0" });
  await signin(den, "start_signin", { profile: acme });
  expect(login.runs).toHaveLength(1);
  // コードの形でないものははじく
  for (const code of ["ちょっと待って", "abc#def", `${CODE} rm -rf ~`, "a1b2C3d4e5F6g7h8"]) {
    await expect(signin(den, "send_signin_code", { profile: acme, code })).rejects.toMatchObject({ code: "invalid" });
  }
  expect(login.runs[0]!.written).toEqual([]);
  expect((await signin(den, "send_signin_code", { profile: acme, code: ` ${CODE}\n` })).state).toBe("checking");
  expect(login.runs[0]!.written).toEqual([`${CODE}\n`]);
  // 済んだら auth status の新しい期限を出し、知らせを片付ける
  const ends = h.clock + 30 * DAY;
  h.authStatus[acme] = signedIn(ends);
  login.runs[0]!.exit(0);
  expect(await signinAt(den, acme, "done")).toMatchObject({ expires_at: ends, error: null });
  expect(await cleared(den)).toEqual([]);
  expect(await notices(den)).toEqual([{ text: expiredText(acme), state: "withdrawn" }]);
  // 済んだ回は、しばらくしたら消す（次に切れたときは始めの形から出す）
  expect((await signinAt(den, acme, "idle")).url).toBeNull();
  // 知らないプロファイルは not_found
  await expect(signin(den, "get_signin", { profile: profileDir("nope") })).rejects.toMatchObject({ code: "not_found" });
});

test("サインインし直す（受け口の道）: den の受け口に届いた code と state を、state が合う claude の localhost の受け口へそのまま回す。claude が失敗で終わったら failed で、始め直せる", async () => {
  const login = fakeLogin();
  const den = await manager([repo("a")]);
  const home = profileDir(null);
  await signin(den, "start_signin", { profile: home });
  await signinAt(den, home, "waiting");
  // 既定のプロファイルには CLAUDE_CONFIG_DIR を渡さない
  expect("CLAUDE_CONFIG_DIR" in login.runs[0]!.env).toBe(false);
  await expect(den.signinDesk.signinCallback("c0de", "other-state")).rejects.toMatchObject({ code: "not_found" });
  await expect(den.signinDesk.signinCallback("c 0de", "St4te-abcdefgh")).rejects.toMatchObject({ code: "invalid" });
  expect(await den.signinDesk.signinCallback("c0de-XYZ", "St4te-abcdefgh")).toBe(home);
  expect(login.fetched).toEqual(["http://localhost:54545/callback?code=c0de-XYZ&state=St4te-abcdefgh"]);
  expect((await signin(den, "get_signin", { profile: home })).state).toBe("checking");
  login.runs[0]!.exit(1);
  // わけの分からない失敗は、理由を付けない（画面は今の様子だけを出す）
  expect(await signinAt(den, home, "failed")).toMatchObject({ error: null });
  // 貼り付けたコードを渡した後に失敗で終わったら、コードが合わなかった
  await signin(den, "start_signin", { profile: home });
  await signinAt(den, home, "waiting");
  expect(login.runs).toHaveLength(2);
  await signin(den, "send_signin_code", { profile: home, code: CODE });
  login.runs[1]!.exit(1);
  expect(await signinAt(den, home, "failed")).toMatchObject({ error: "コードが合いませんでした。" });
});

test("サインインし直す: 時間切れになったら、走っている claude を止めて failed にする", async () => {
  const login = fakeLogin();
  h.signin!.timeout = 200;
  const den = await manager([repo("a")]);
  const home = profileDir(null);
  await signin(den, "start_signin", { profile: home });
  expect(await signinAt(den, home, "failed")).toMatchObject({ error: "時間内にサインインが済みませんでした。" });
  expect(login.runs[0]!.killed).toBe(true);
});

test("アカウントの通知は den のもの: 人格は登録も聞き直しも取り下げもできず、答えられない。利用者は片付けられる", async () => {
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a"), repo("b", "acme")]);
  h.authStatus[profileDir("acme")] = signedOut;
  await loginTick(den);
  const [id] = await waitingIds(den);
  await expect(den.questionDesk.askQuestion(SUPPORT_ID, "ほかの文", undefined, undefined, undefined, "account")).rejects.toMatchObject({ code: "invalid" });
  await expect(den.questionDesk.askQuestion(SUPPORT_ID, "ほかの文", undefined, id, undefined)).rejects.toMatchObject({ code: "conflict" });
  await expect(den.questionDesk.withdrawQuestion(SUPPORT_ID, id, "要らない")).rejects.toMatchObject({ code: "conflict" });
  await expect(den.questionDesk.recordAnswer(SUPPORT_ID, id, null, "済んだ")).rejects.toMatchObject({ code: "invalid", message: `${id} はアカウントの通知なので、答えるものがありません` });
  expect((await den.questionDesk.dismissQuestion(id!)).question).toMatchObject({ kind: "account", state: "withdrawn" });
  // ask_question の種類に、アカウントは見せない
  const ask = MCP_TOOLS.find((tool) => tool.name === "ask_question")!.inputSchema as unknown as { properties: { kind: { enum: string[] } } };
  expect(ask.properties.kind.enum).toEqual(["question", "approval", "notice"]);
});

test("サインインし直す: claude を起動できなければ failed にし、置いた代わりの xdg-open のフォルダーを残さない", async () => {
  fakeLogin();
  h.signin!.spawn = () => {
    throw new Error("spawn ENOENT");
  };
  const den = await manager([repo("a")]);
  const home = profileDir(null);
  expect(await signin(den, "start_signin", { profile: home })).toMatchObject({ state: "failed", error: "claude を起動できませんでした。" });
  await Bun.sleep(50);
  expect((await readdir(h.dir)).filter((name) => name.startsWith("den-signin-"))).toEqual([]);
});

test("list_signins: 見張るプロファイルごとに、使うリポジトリの数、期限とその段階、アカウント（メールアドレス・組織・Team か）を返す。読めなかったプロファイルは null", async () => {
  h.clock = day(0, 9);
  const den = await manager([repo("a"), repo("b"), repo("c", "acme"), repo("d", "zeta"), repo("e", "unreadable")]);
  const [home, acme, zeta, unreadable] = [profileDir(null), profileDir("acme"), profileDir("zeta"), profileDir("unreadable")];
  const personal = { email: "me@example.com", orgName: "me@example.com's Organization", subscriptionType: "max" };
  h.authStatus.default = { ...signedIn(day(30, 9)), ...personal };
  h.authStatus[acme] = { ...signedIn(day(1, 9)), email: "me@example.com", orgName: "Acme", subscriptionType: "team" };
  h.authStatus[zeta] = "throw";
  expect(await callTool(den, "panel", "list_signins", {})).toEqual({
    profiles: [
      { profile: home, repos: 2, logged_in: true, expires_at: day(30, 9), stage: null, account: { email: "me@example.com", org: "me@example.com's Organization", team: false } },
      { profile: acme, repos: 1, logged_in: true, expires_at: day(1, 9), stage: "soon", account: { email: "me@example.com", org: "Acme", team: true } },
      // ディレクトリがあるかを確かめられなくても、そのプロファイルだけ読めないことにし、claude auth status は走らせない
      { profile: unreadable, repos: 1, logged_in: null, expires_at: null, stage: null, account: null },
      { profile: zeta, repos: 1, logged_in: null, expires_at: null, stage: null, account: null },
    ],
  });
  expect(h.authCalls).not.toContain(unreadable);
  // サインインしていなければ切れた段階。アカウントの分からない答えは null
  h.authStatus.default = signedOut;
  expect((await den.signinDesk.listSignins()).profiles[0]).toMatchObject({ logged_in: false, stage: "expired", account: null });
});

test("連絡を登録できなければ記録せず、次の見回りでやり直す。1 つのプロファイルで投げても、残りのプロファイルは読む", async () => {
  // サポートのいない den では登録できない
  const without = await manager([repo("a"), repo("b", "acme")]);
  const acme = profileDir("acme");
  h.authStatus.default = "throw";
  h.authStatus[acme] = signedOut;
  await loginTick(without);
  expect(h.authCalls).toEqual([undefined, acme]);
  // 同じ den.db で、サポートのいる den に替えたら知らせる
  h.support = { dir: join(h.dir, "config") };
  const den = await manager([repo("a"), repo("b", "acme")]);
  await loginTick(den);
  expect(await waiting(den)).toEqual([{ text: expiredText(acme), state: "waiting" }]);
});
