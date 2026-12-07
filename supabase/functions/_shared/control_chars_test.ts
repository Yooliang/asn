import { assertEquals } from "jsr:@std/assert@1";
import { sanitizeClaudeMod } from "./claude_mod.ts";
import { CONTROL_CHARS_ALL, hasControl } from "./control_chars.ts";

Deno.test("控制字元：取代要把每一個都換掉，不是只換第一個", () => {
  const dirty = "甲\u0000乙\u0001丙\u007f丁";
  assertEquals(dirty.replace(CONTROL_CHARS_ALL, " "), "甲 乙 丙 丁");
  assertEquals(sanitizeClaudeMod({ state: "failed", reason: dirty })?.reason, "甲 乙 丙 丁");
});

Deno.test("控制字元：判斷用的那支連問兩次答案一樣", () => {
  assertEquals([hasControl("x\u0000"), hasControl("x\u0000"), hasControl("xy")], [true, true, false]);
});
