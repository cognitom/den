// 探す欄（「完了」の DoneFind と、フィルターの画面のキーワードの欄）に、自動入力の候補を出させない印が付いていることを、ヘッドレス DOM（happy-dom）で確かめる（console/noAutofill.ts）。
import { useConsoleDom } from "./console-dom.tsx";
import { afterEach, expect, test } from "bun:test";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { DoneFind } from "../console/DoneList.tsx";
import { Find } from "../console/FilterView.tsx";

useConsoleDom();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function draw(el: ReactElement): HTMLInputElement {
  const box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  act(() => root!.render(el));
  const input = box.querySelector("input");
  if (!input) throw new Error("探す欄が出ない");
  return input;
}

function expectNoAutofill(input: HTMLInputElement) {
  expect(input.getAttribute("type")).toBe("search");
  expect(input.getAttribute("autocomplete")).toBe("off");
  expect(input.getAttribute("data-1p-ignore")).toBe("true");
  expect(input.getAttribute("data-lpignore")).toBe("true");
  expect(input.getAttribute("data-bwignore")).toBe("true");
  expect(input.getAttribute("data-form-type")).toBe("other");
}

test("「完了」の探す欄に、自動入力の候補を出させない印が付く", () => {
  expectNoAutofill(draw(createElement(DoneFind, { value: "", onChange: () => {}, onClose: () => {} })));
});

test("フィルターの画面のキーワードの欄に、自動入力の候補を出させない印が付く", () => {
  expectNoAutofill(draw(createElement(Find, { id: "f", countId: "fc", value: "", onChange: () => {}, count: null })));
});
