import { afterAll, expect, test } from "bun:test";
import { Analyzer } from "../src/analyze.ts";
import { scanMerges } from "../src/github.ts";
import { renderMatch } from "../src/rules.ts";

type Result = { ok: true; ms: number; readable: boolean; unclear: boolean; merges: number; shell: number } | { ok: false; error: string } | "timeout";

/**
 * 入力の名前を Worker に渡して解析を走らせる。Worker が ready を返してから、返ってこないときのために 3 秒で打ち切る
 * （入力の組み立てと結果の受け渡しも含むので、並列で走らせても収まるよう間を取る）。
 * 解析の遅さは、Worker の中で測った時間（`ms`）が 1 秒に収まるかで見る（`parsed`）。
 */
async function run(name: string): Promise<Result> {
  const worker = new Worker(new URL("./parse-worker.ts", import.meta.url).href);
  try {
    await new Promise<void>((resolve) => {
      worker.onmessage = () => resolve();
    });
    return await new Promise<Result>((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), 3000);
      worker.onmessage = (event: MessageEvent<Result>) => {
        clearTimeout(timer);
        resolve(event.data);
      };
      worker.postMessage(name);
    });
  } finally {
    worker.terminate();
  }
}

/**
 * `run` の結果が例外なく返り、Worker の中で測った解析の時間が 1 秒に収まることを確かめて、結果を返す。
 * Worker の中の時間も実際にかかった時間で、並列で走らせると CPU を取り合って揺れるので、1 秒を超えたら同じ入力を 1 回だけ測り直し、2 回とも超えたときだけ失敗にする。
 */
async function parsed(name: string) {
  let result = await run(name);
  expect({ name, result }).toMatchObject({ name, result: { ok: true } });
  if ((result as { ms: number }).ms >= 1000) {
    result = await run(name);
    expect({ name, result }).toMatchObject({ name, result: { ok: true } });
  }
  expect((result as { ms: number }).ms).toBeLessThan(1000);
  return result;
}

test("深い入れ子・長い前置き・長い引用符のコマンドも 1 秒以内に読み終え、例外を投げない", async () => {
  // gh pr merge の後に $( が 2 万個（閉じない・閉じる）
  for (const name of ["open-substitutions", "closed-substitutions"]) {
    expect({ name, result: await parsed(name) }).toMatchObject({ name, result: { unclear: true, merges: 0 } });
  }
  // sudo を 20 万回の後に x（長さの上限を超えるので「読み切れないコマンド」）と、上限に収まる 5 万 2 千回
  expect(await parsed("sudo-prefixes")).toMatchObject({ readable: false, shell: 1 });
  expect(await parsed("sudo-prefixes-under-limit")).toMatchObject({ readable: true, shell: 52000 });
  // 1 MB の引用符の内容は、長さの上限（256 KB）を超えるので読めない扱い
  expect(await parsed("quoted-1mb")).toMatchObject({ readable: false, unclear: false });
  // 上限に収まる長い引用符は読む
  expect(await parsed("quoted-under-limit")).toMatchObject({ readable: true, merges: 1 });
}, 20000);

const analyzer = new Analyzer();
afterAll(() => analyzer.close());
/** 長さの上限（256 KB）に収まる `$((` の並び。手元で読み切るのに 0.8 秒ほどかかる。 */
const ARITHMETIC = "gh pr merge " + "$((".repeat(Math.floor(((1 << 18) - 12) / 3));

test("上限に収まる `$((` の並びは、マージ権の判定（フック）では読み切れないコマンドとして止め、フックの待ち（5 秒）に収まる", () => {
  const started = performance.now();
  expect(scanMerges(ARITHMETIC)).toMatchObject({ merges: [], unclear: true });
  expect(performance.now() - started).toBeLessThan(3000);
});

test("上限に収まる `$((` の並びは、トランスクリプトの読み取り（1 行 1 秒で打ち切る）で読み終えても打ち切られても、後ろの行を読む", async () => {
  const lines = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "a1", name: "Bash", input: { command: ARITHMETIC } }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "s1", name: "Bash", input: { command: "sudo ls" } }] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s1", content: "" }] } }),
  ];
  const read = await analyzer.talk(new TextEncoder().encode(lines.join("\n")));
  expect(read.done).toBe(true);
  // 打ち切ったなら、コマンドを解析せずに読み直した行としてログに残す
  expect(read.skipped.every((skip) => skip.reason === "slow")).toBe(true);
  const found = read.items.find((item) => item.kind === "rules" && item.id === "s1");
  expect(found?.kind === "rules" && found.matches.map((match) => renderMatch(match, { own: "o/a", repos: [] })?.text)).toEqual(["sudo を実行"]);
}, 20000);
