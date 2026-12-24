import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Peers } from "../src/state/peers.ts";

test("アドレスの書き方の揺れ（cse_、[ref]）を揃えて引く。名前は覚えない", () => {
  const peers = new Peers();
  expect(peers.learn("bridge:cse_x1", "🦊 den")).toBe(true);
  expect(peers.learn("🦊 den", "名前")).toBe(false);
  expect(peers.nameOf("bridge:session_x1")).toBe("🦊 den");
  expect(peers.nameOf("bridge:session_x1 [3fa9c1]")).toBe("🦊 den");
  expect(peers.nameOf("bridge:session_x2")).toBeNull();
  expect(peers.nameOf("🦊 den")).toBeNull();
});

test("keyOf はアドレスを揃えた形に、名前をその名前で一番新しく覚えたアドレスに直す", () => {
  const peers = new Peers();
  peers.learn("bridge:session_old", "🔧 dotfiles");
  peers.learn("bridge:cse_new", "🔧 dotfiles");
  expect(peers.keyOf("bridge:cse_x [3fa9c1]")).toBe("bridge:session_x");
  expect(peers.keyOf(" 🔧 dotfiles ")).toBe("bridge:session_new");
  expect(peers.keyOf("知らない人")).toBeNull();
});

test("上限を超えたら古いものから捨てる。覚え直したものは新しい側へ動く", () => {
  const peers = new Peers(null, 2);
  peers.learn("bridge:session_a", "A");
  peers.learn("bridge:session_b", "B");
  peers.learn("bridge:session_a", "A");
  peers.learn("bridge:session_c", "C");
  expect(peers.nameOf("bridge:session_a")).toBe("A");
  expect(peers.nameOf("bridge:session_b")).toBeNull();
  expect(peers.nameOf("bridge:session_c")).toBe("C");
});

test("保存して読み直せる。壊れたファイルは無視する", async () => {
  const dir = await mkdtemp(join(tmpdir(), "den-peers-"));
  const path = join(dir, "state/peers.json");
  const peers = new Peers(path);
  peers.learn("uds:/tmp/1.sock", "#78 - 送り先の名前");
  await peers.save();
  const again = new Peers(path);
  await again.load();
  expect(again.nameOf("uds:/tmp/1.sock")).toBe("#78 - 送り先の名前");

  await Bun.write(path, "{");
  const broken = new Peers(path);
  await broken.load();
  expect(broken.nameOf("uds:/tmp/1.sock")).toBeNull();
});
