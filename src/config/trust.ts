import { chmod, rename, stat } from "node:fs/promises";
import { DenError } from "../state/errors.ts";

type ClaudeConfig = { projects?: Record<string, Record<string, unknown>> } & Record<string, unknown>;

/**
 * `~/.claude.json` でディレクトリを trust 済みにする。書いたら true を返す。
 * 済んでいれば書かない。ほかのキーはそのまま残す。
 */
export async function ensureTrusted(configPath: string, dir: string): Promise<boolean> {
  const config = await readConfig(configPath);
  const projects = config.projects ?? {};
  const project = projects[dir] ?? {};
  if (project.hasTrustDialogAccepted === true) return false;

  config.projects = { ...projects, [dir]: { ...project, hasTrustDialogAccepted: true } };
  const mode = (await stat(configPath)).mode & 0o777;
  const temp = `${configPath}.den-${process.pid}.tmp`;
  await Bun.write(temp, JSON.stringify(config, null, 2));
  await chmod(temp, mode);
  await rename(temp, configPath);
  return true;
}

async function readConfig(path: string): Promise<ClaudeConfig> {
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch (error) {
    throw new DenError("claude_failed", `${path} を読めないので、ディレクトリを trust できません: ${messageOf(error)}`);
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new DenError("claude_failed", `${path} を JSON として読めないので、ディレクトリを trust できません: ${messageOf(error)}`);
  }
  if (!isObject(config) || (config.projects !== undefined && !isObject(config.projects))) {
    throw new DenError("claude_failed", `${path} のスキーマが想定と違うので、ディレクトリを trust できません`);
  }
  const projects = config.projects as Record<string, unknown> | undefined;
  if (projects && Object.values(projects).some((value) => !isObject(value))) {
    throw new DenError("claude_failed", `${path} の projects のスキーマが想定と違うので、ディレクトリを trust できません`);
  }
  return config as ClaudeConfig;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
