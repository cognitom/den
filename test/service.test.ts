import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult } from "../src/maintenance/doctor.ts";
import { EXEC_START, runService, serviceUnit } from "../src/maintenance/service.ts";

let home: string;
let runs: string[][];
let out: string[];
let err: string[];
let code: number;
let linger: string;
/** サービスの PATH で den が見つかるか。探した PATH。 */
let found: boolean;
let searched: string[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "den-service-"));
  runs = [];
  out = [];
  err = [];
  code = 0;
  linger = "yes";
  found = true;
  searched = [];
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const unitFile = () => join(home, ".config/systemd/user/den.service");

const install = (args = ["install"], configDir = join(home, ".config/den")) =>
  runService(args, {
    home,
    configDir,
    user: "u",
    which: (name, path) => {
      searched.push(path);
      return found && name === "den" ? join(home, ".local/bin/den") : null;
    },
    run: async (command): Promise<RunResult> => {
      runs.push(command);
      if (command[0] === "loginctl") return { code: 0, stdout: `${linger}\n`, stderr: "" };
      return { code, stdout: "", stderr: code ? "Failed to connect to bus\n" : "" };
    },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });

/** den service install の書く定義と違う定義。 */
const OTHER_UNIT = "[Service]\nExecStart=/usr/bin/env den serve\n";

test("サービスの定義: PATH の den serve を起動し、den.env を読む（なくてもよい）。den のリポジトリの場所を入れない", () => {
  const unit = serviceUnit({ home: "/home/u", configDir: "/home/u/.config/den" });
  expect(EXEC_START).toBe("/usr/bin/env den serve");
  expect(unit).toContain(`\nExecStart=${EXEC_START}\n`);
  expect(unit).toContain("\nEnvironmentFile=-%h/.config/den/den.env\n");
  expect(unit).toContain("\nEnvironment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin\n");
  expect(unit).not.toContain("projects");
  expect(unit).not.toContain("dist/den");
  expect(unit).not.toContain("/.env");
  expect(unit).not.toContain("DEN_CONFIG_DIR");
  // POST /restart の 75 で起動し直し、人格を巻き添えにしない
  for (const line of ["SuccessExitStatus=75", "RestartForceExitStatus=75", "KillMode=process", "WantedBy=default.target"]) expect(unit).toContain(`\n${line}\n`);
});

test("サービスの定義: den の設定の場所が既定でなければ、そこの den.env を読み、DEN_CONFIG_DIR も渡す。% は逃がす", () => {
  const unit = serviceUnit({ home: "/home/u", configDir: "/srv/den%x" });
  expect(unit).toContain("\nEnvironmentFile=-/srv/den%%x/den.env\n");
  expect(unit).toContain("\nEnvironment=DEN_CONFIG_DIR=/srv/den%%x\n");
});

test("den service install: サービスの PATH で den を探してから定義を書き、daemon-reload と enable --now を打つ", async () => {
  expect(await install()).toBe(0);
  expect(searched).toEqual([`${home}/.local/bin:/usr/local/bin:/usr/bin:/bin`]);
  expect(await Bun.file(unitFile()).text()).toBe(serviceUnit({ home, configDir: join(home, ".config/den") }));
  expect(runs).toEqual([["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", "den"], ["loginctl", "show-user", "u", "--property=Linger", "--value"]]);
  expect(out[0]).toBe("~/.config/systemd/user/den.service を書きました");
  expect(err).toEqual([]);
  // 書き直すと、変わらないことを出す
  out = [];
  expect(await install()).toBe(0);
  expect(out[0]).toBe("~/.config/systemd/user/den.service は変わりません");
  expect(out.some((line) => line.includes("systemctl --user restart den"))).toBe(false);
});

test("den service install: サービスの PATH に den がなければ、何も書かず打たずに 1 で終え、置き場所を出す", async () => {
  found = false;
  expect(await install()).toBe(1);
  expect(err).toEqual(["サービスの PATH（~/.local/bin:/usr/local/bin:/usr/bin:/bin）に実行できる den がありません。den の実行ファイルを ~/.local/bin/den に置いてから実行し直してください"]);
  expect(await Bun.file(unitFile()).exists()).toBe(false);
  expect(runs).toEqual([]);
});

test("den service install: 違う定義があれば、書き直して起動し直し方を出す", async () => {
  await Bun.write(unitFile(), OTHER_UNIT);
  expect(await install()).toBe(0);
  expect(err).toEqual([]);
  expect(await Bun.file(unitFile()).text()).toBe(serviceUnit({ home, configDir: join(home, ".config/den") }));
  expect(out.at(-1)).toBe("動いている den を新しい定義で再起動するには: systemctl --user restart den");
});

test("den service install: ユーザの名前が取れなければ Linger を確かめない", async () => {
  linger = "no";
  const code = await runService(["install"], {
    home,
    configDir: join(home, ".config/den"),
    which: () => join(home, ".local/bin/den"),
    run: async (command): Promise<RunResult> => {
      runs.push(command);
      return { code: 0, stdout: "no\n", stderr: "" };
    },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  });
  expect(code).toBe(0);
  expect(runs.filter((command) => command[0] === "loginctl")).toEqual([]);
  expect(err).toEqual([]);
});

test("den service install: Linger が付いていなければ知らせる（定義は書いて 0）", async () => {
  linger = "no";
  expect(await install()).toBe(0);
  expect(err).toEqual(["loginctl の Linger が付いていません（ログアウトすると den が止まります）。常駐させるなら: loginctl enable-linger u"]);
});

test("den service install: systemctl が失敗すれば 1。使い方の誤りは 2", async () => {
  code = 1;
  expect(await install()).toBe(1);
  expect(err).toEqual(["systemctl --user daemon-reload が失敗しました（Failed to connect to bus）"]);
  expect(await install([])).toBe(2);
  expect(await install(["install", "--x"])).toBe(2);
});
