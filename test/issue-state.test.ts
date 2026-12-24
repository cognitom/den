import { expect, test } from "bun:test";
import { trustedAccounts } from "../src/state/issue-state.ts";

test("DEN_TRUSTED_ACCOUNTS は GitHub のアカウントをカンマか空白で区切って読み、頭の @ を外す", () => {
  expect(trustedAccounts(undefined)).toEqual([]);
  expect(trustedAccounts("")).toEqual([]);
  expect(trustedAccounts("alice")).toEqual(["alice"]);
  expect(trustedAccounts(" alice, @bob  carol,,")).toEqual(["alice", "bob", "carol"]);
});
