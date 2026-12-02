/** ファイルの置き場所を確かめる・書く小さな関数。 */
import { randomBytes } from "node:crypto";
import { readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";

/** ファイルの内容。なければ null。読めなければ（権限がない、ディレクトリなど）投げる。 */
export async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw error;
  }
}

/** ディレクトリか（リンクはたどる）。なければ false。 */
export async function isDir(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isDirectory(), () => false);
}

/** ふつうのファイルか（リンクはたどる）。なければ false。 */
export async function isFile(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isFile(), () => false);
}

/** シンボリックリンクをたどって、同じファイルか。たどれないパスは、そのままの字で比べる。 */
export async function sameFile(a: string, b: string): Promise<boolean> {
  const real = (path: string) => realpath(path).catch(() => path);
  return (await real(a)) === (await real(b));
}

/**
 * 隣の一時ファイルに書いて名前を替える。一時ファイルは作った時から `mode`（既定 `0644`。umask はかかる）にする（後から chmod すると、その間に他のユーザが読める）。
 * 一時ファイルは `wx` で作り、既にあるファイルには書かない。失敗したら一時ファイルを消す。
 */
export async function writeAtomic(file: string, text: string, mode = 0o644): Promise<void> {
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, text, { mode, flag: "wx" });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
