import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offPathDen, supportSettings, writeSupportSettings } from "../src/config/support.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "den-support-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("PATH の den でない den を動かしていれば、その実行ファイルを返す。PATH の den と同じ（シンボリックリンクも）なら返さない", async () => {
  const dist = join(dir, "projects/den/dist/den");
  await Bun.write(dist, "#!/bin/sh\n");
  await Bun.write(join(dir, "bin/.keep"), "");
  await symlink(dist, join(dir, "bin/den"));
  expect(await offPathDen(dist, join(dir, "bin/den"))).toEqual([]);
  expect(await offPathDen(dist, dist)).toEqual([]);
  expect(await offPathDen(dist, null)).toEqual([dist]);
  expect(await offPathDen(dist, join(dir, "other/den"))).toEqual([dist]);
  // bun src/cli.ts などで動かしているときは足さない
  expect(await offPathDen("/usr/bin/bun", null)).toEqual([]);
});

test("サポートには、各プロファイルのトランスクリプトを読む許可だけを足し、書く許可は足さない", () => {
  const settings = supportSettings("/home/u/.config/den", {}, [], undefined, undefined, ["/home/u/.claude", "/home/u/.claude-work", "/home/u/.claude"]);
  const permissions = settings.permissions as { allow: string[]; additionalDirectories?: string[] };
  expect(permissions.allow.filter((rule) => rule.includes("/projects"))).toEqual(["Read(//home/u/.claude/projects/**)", "Read(//home/u/.claude-work/projects/**)"]);
  expect(permissions.additionalDirectories).toEqual(["/home/u/.claude/projects", "/home/u/.claude-work/projects"]);
  // プロファイルがなければ足さない
  expect((supportSettings("/home/u/.config/den").permissions as Record<string, unknown>).additionalDirectories).toBeUndefined();
});

test("ディレクトリのないプロファイルには、トランスクリプトを読む許可を付けない", async () => {
  const profile = join(dir, ".claude");
  await Bun.write(join(profile, "settings.json"), "{}");
  const file = join(dir, "state", "settings.json");
  await writeSupportSettings({ file, dir: join(dir, "config"), profileDir: profile, profileDirs: [profile, join(dir, ".claude-missing")] });
  const permissions = ((await Bun.file(file).json()) as { permissions: { allow: string[]; additionalDirectories?: string[] } }).permissions;
  expect(permissions.allow.filter((rule) => rule.includes("/projects"))).toEqual([`Read(/${join(profile, "projects")}/**)`]);
  expect(permissions.additionalDirectories).toEqual([join(profile, "projects")]);
  // どのプロファイルもなければ、どちらも付けない
  await writeSupportSettings({ file, dir: join(dir, "config"), profileDir: profile, profileDirs: [join(dir, ".claude-missing")] });
  const none = ((await Bun.file(file).json()) as { permissions: { allow: string[]; additionalDirectories?: string[] } }).permissions;
  expect(none.allow.some((rule) => rule.includes("/projects"))).toBe(false);
  expect(none.additionalDirectories).toBeUndefined();
});
