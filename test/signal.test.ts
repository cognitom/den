import { expect, spyOn, test } from "bun:test";
import { Signal } from "../src/state/signal.ts";

test("受け手は、登録した順に、emit の中で呼ばれる", () => {
  const signal = new Signal<string>();
  const calls: string[] = [];
  signal.emit("受け手なし");
  signal.on((value) => calls.push(`1:${value}`));
  signal.on((value) => calls.push(`2:${value}`));
  calls.push("前");
  signal.emit("a");
  calls.push("間");
  signal.emit("b");
  calls.push("後");
  expect(calls).toEqual(["前", "1:a", "2:a", "間", "1:b", "2:b", "後"]);
});

test("受け手が投げても、emit は投げず、ログに出して次の受け手を呼ぶ", () => {
  const signal = new Signal<string>();
  const calls: string[] = [];
  const failure = new Error("だめ");
  signal.on(() => {
    throw failure;
  });
  signal.on((value) => calls.push(value));
  const log = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(() => signal.emit("a")).not.toThrow();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]).toContain(failure);
  } finally {
    log.mockRestore();
  }
  expect(calls).toEqual(["a"]);
});
