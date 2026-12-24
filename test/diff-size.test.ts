import { expect, test } from "bun:test";
import { isExcludedFile, isLockFile, kindOf, splitDiff, sumDiff } from "../src/transcript/diff-size.ts";

test("対象外フォルダを決めていなければ、途中に test か tests のフォルダがあるものだけを除く。ファイル名では見分けない", () => {
  for (const path of ["test/a.ts", "tests/unit/a.py", "src/Tests/a.php", "apps/web/TEST/fixtures/a.json"]) {
    expect([path, isExcludedFile(path)]).toEqual([path, true]);
  }
  for (const path of ["src/__tests__/a.js", "e2e/a.ts", "spec/models/user_spec.rb", "docs/spec/frontend.md", "src/a.test.ts", "src/a.spec.tsx", "src/UserTest.php", "src/test.ts", "src/tests", "src/latest/a.ts"]) {
    expect([path, isExcludedFile(path)]).toEqual([path, false]);
  }
});

test("対象外フォルダを決めたら、直下からのそのフォルダの下だけを除く。test と tests は見ない（#1135）", () => {
  const dirs = ["spec", "apps/web/e2e"];
  for (const path of ["spec/a_spec.rb", "spec/models/user_spec.rb", "apps/web/e2e/a.ts"]) expect([path, isExcludedFile(path, dirs)]).toEqual([path, true]);
  for (const path of ["res/solr/test/a.xml", "test/a.ts", "docs/spec/frontend.md", "spec.md", "specs/a.rb", "Spec/a.rb", "e2e/a.ts"]) {
    expect([path, isExcludedFile(path, dirs)]).toEqual([path, false]);
  }
  const files = ["spec/a.rb", "res/solr/test/b.rb", "docs/spec/c.rb"].map((path) => ({ path, added: 2, removed: 1 }));
  expect(splitDiff(files, ["spec"])).toEqual({ many_files: false, added: 4, removed: 2, kinds: [{ name: ".rb", added: 4, removed: 2 }], excluded: { added: 2, removed: 1 } });
});

test("test と見本の書き出しのフォルダを入れると、見本の書き出しの差分も対象外になる（#1288）", () => {
  const files: Array<[string, number, number]> = [
    ["panel/view-repos.js", 10, 4],
    ["test/panel/shots-repos.mjs", 6, 2],
    ["docs/spec/mocks/repos-edit.html", 800, 790],
    ["docs/spec/mocks/index.html", 3, 3],
    ["docs/spec/frontend.md", 1, 1],
    ["bun.lock", 30, 20],
  ];
  expect(splitDiff(files.map(([path, added, removed]) => ({ path, added, removed })), ["test", "docs/spec/mocks"])).toEqual({
    many_files: false,
    added: 11,
    removed: 5,
    kinds: [
      { name: ".js", added: 10, removed: 4 },
      { name: ".md", added: 1, removed: 1 },
    ],
    excluded: { added: 809, removed: 795 },
  });
});

test("ロックファイルは、置き場によらずファイル名で見分ける", () => {
  for (const path of ["bun.lock", "apps/web/package-lock.json", "yarn.lock", "pnpm-lock.yaml", "composer.lock", "Gemfile.lock"]) expect(isLockFile(path)).toBe(true);
  for (const path of ["package.json", "src/lock.ts", "bun.lock.md"]) expect(isLockFile(path)).toBe(false);
});

test("内訳の名前は拡張子。拡張子のないファイルはファイル名", () => {
  expect(["src/a.ts", "src/a.d.ts", "img/A.PNG", "Justfile", "app/.gitignore", "a.b/Dockerfile"].map(kindOf)).toEqual([".ts", ".ts", ".png", "Justfile", ".gitignore", "Dockerfile"]);
});

test("対象外フォルダとロックファイルを除いた行数と、拡張子ごとの内訳と、対象外の行数を数える（#1121 のファイル）", () => {
  const files: Array<[string, number, number]> = [
    ["docs/spec/appendix/mcp-tools.md", 1, 1],
    ["panel/load.js", 1, 1],
    ["src/initial.ts", 2, 1],
    ["src/manager.ts", 26, 10],
    ["src/tools.ts", 8, 2],
    ["test/api.test.ts", 1, 1],
    ["test/initial.test.ts", 7, 3],
    ["test/manager.test.ts", 20, 0],
    ["test/mcp.test.ts", 21, 1],
    ["test/panel/web-page.mjs", 1, 1],
    ["test/site.test.ts", 1, 1],
    // #1121 にはない、数に入らないファイル
    ["bun.lock", 300, 200],
    ["test/fixtures/package-lock.json", 40, 0],
    ["docs/a.png", 0, 0],
  ];
  expect(splitDiff(files.map(([path, added, removed]) => ({ path, added, removed })))).toEqual({
    many_files: false,
    added: 38,
    removed: 15,
    kinds: [
      { name: ".ts", added: 36, removed: 13 },
      { name: ".js", added: 1, removed: 1 },
      { name: ".md", added: 1, removed: 1 },
    ],
    excluded: { added: 51, removed: 7 },
  });
});

test("複数の PR の変化量を足す。ファイルの多い PR があれば、分けた PR も対象外の分を足し戻した全体の数で足す（#1375）", () => {
  const a = splitDiff([{ path: "src/a.ts", added: 3, removed: 1 }, { path: "test/a.test.ts", added: 5, removed: 0 }]);
  const b = splitDiff([{ path: "src/b.ts", added: 2, removed: 2 }, { path: "README.md", added: 1, removed: 0 }]);
  expect(sumDiff([])).toBeNull();
  expect(sumDiff([a])).toBe(a);
  expect(sumDiff([a, b])).toEqual({
    many_files: false,
    added: 6,
    removed: 3,
    kinds: [
      { name: ".ts", added: 5, removed: 3 },
      { name: ".md", added: 1, removed: 0 },
    ],
    excluded: { added: 5, removed: 0 },
  });
  expect(sumDiff([a, { many_files: true, added: 400, removed: 100 }])).toEqual({ many_files: true, added: 408, removed: 101 });
});
