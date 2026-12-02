import { expect, test } from "bun:test";
import { join } from "node:path";

const SCRIPT = "python3 ${CLAUDE_PLUGIN_ROOT}/scripts/skill.py";
const SAVE_DIARY = "mcp__plugin_den_den__save_diary";
const STEPS = ["whoami", "oyasumi", "nap", "den"];

/** スキルの前付けと、本文の ```bash のコマンド（サポートの `<den>` は除く）。 */
async function readSkill(name: string) {
  const text = await Bun.file(join(import.meta.dir, "..", "plugin", "skills", name, "SKILL.md")).text();
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text)![1]!;
  const meta = Bun.YAML.parse(front) as { "allowed-tools"?: string[] };
  const commands = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1]!.trimEnd()).filter((block) => !block.startsWith("<den>"));
  return { text, rules: meta["allowed-tools"] ?? [], commands };
}

/**
 * 許可のルール `Bash(…)` に合うか。Claude Code の説明（permissions の「Wildcard patterns」）のとおり、ルールはコマンドの文全体に当て、
 * `*` は空白を含む何にでも合う。説明にない当て方には頼らない。
 */
function allows(rule: string, command: string) {
  const match = /^Bash\(([\s\S]*)\)$/.exec(rule);
  if (!match) return false;
  const parts = match[1]!.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join("[\\s\\S]*")}$`).test(command);
}
const allowed = (rules: string[], command: string) => rules.some((rule) => allows(rule, command));

const USES = { oyasumi: ["whoami", "oyasumi"], hikitsugi: ["whoami"], nap: ["nap"], den: ["den"] } as const;

for (const [name, steps] of Object.entries(USES)) {
  test(`スキル ${name} の allowed-tools は、本文と同じ字のスクリプトの手順（と save_diary）だけを許す`, async () => {
    const { text, rules, commands } = await readSkill(name);
    const diary = name === "oyasumi" || name === "hikitsugi";
    // ルールは、使う手順のスクリプトと、日記を書くスキルの save_diary だけ
    expect(rules).toEqual([...steps.map((step) => `Bash(${SCRIPT} ${step})`), ...(diary ? [SAVE_DIARY] : [])]);
    for (const step of steps) expect(STEPS).toContain(step);
    // 本文のスクリプトのコマンドは、ルールと同じ字
    const scripts = commands.filter((command) => command.startsWith("python3 ${CLAUDE_PLUGIN_ROOT}"));
    expect(scripts).toEqual(steps.map((step) => `${SCRIPT} ${step}`));
    for (const command of scripts) expect(allowed(rules, command)).toBe(true);
    // ほかのコマンドはない（save_diary が見つからないときに Unix ソケットへ送る道は持たない）
    expect(commands.filter((command) => !scripts.includes(command))).toEqual([]);
    expect(text).not.toContain("http://den/diary");
    if (diary) {
      // 読み込み済みなら ToolSearch は空で返るので、使えればそのまま使う
      expect(text).toContain("`save_diary` が使えれば、そのまま使う。見当たらなければ、ToolSearch で読み込む。");
    }
    // 手順や引数・リダイレクトを足したもの、ほかの手順、python3 -c は許さない
    for (const command of scripts) {
      for (const injected of [`${command} x`, `${command} -o x`, `${command} > ~/.ssh/authorized_keys`, `${command} 2> x`, `${command}; rm -rf ~`, `${command} | sh`]) {
        expect(allowed(rules, injected)).toBe(false);
      }
    }
    for (const step of STEPS.filter((step) => !(steps as readonly string[]).includes(step))) expect(allowed(rules, `${SCRIPT} ${step}`)).toBe(false);
    for (const other of ["python3 -c 'print(1)'", "python3 x.py", "curl -s -m 20 --unix-socket ~/.local/state/den/den.sock http://den/personas"]) {
      expect(allowed(rules, other)).toBe(false);
    }
  });
}
