import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { parseWaitingNotice } from "./waiting_notice.ts";

Deno.test("收視窗名、種類；選擇框才收內容", () => {
  assertEquals(parseWaitingNotice({ window: " 小乙 ", kind: "input", detail: "問題：要選哪一個？" }), { window: "小乙", kind: "input", detail: "問題：要選哪一個？", tool: null });
  assertEquals(parseWaitingNotice({ window: "小乙", kind: "other" }), { window: "小乙", kind: "other", detail: null, tool: null });
});

Deno.test("權限框只收工具名，內容丟掉", () => {
  assertEquals(parseWaitingNotice({ window: "小乙", kind: "permission", tool: "Bash", detail: "x" }), { window: "小乙", kind: "permission", detail: null, tool: "Bash" });
  assertEquals(parseWaitingNotice({ window: "小乙", kind: "permission", tool: "rm -rf /" })?.tool, null);
  assertEquals(parseWaitingNotice({ window: "小乙", kind: "input", tool: "Bash" })?.tool, null);
  assertEquals(parseWaitingNotice({ window: "小乙", kind: "permission", detail: "rm -rf /" }), { window: "小乙", kind: "permission", detail: null, tool: null });
  assertEquals(parseWaitingNotice({ window: "小乙", kind: "other", detail: "x" }), { window: "小乙", kind: "other", detail: null, tool: null });
});

Deno.test("控制字元拿掉，內容限長", () => {
  assertEquals(parseWaitingNotice({ window: "小\n乙", kind: "input", detail: "甲\n乙" }), { window: "小乙", kind: "input", detail: "甲 乙", tool: null });
  assertEquals([...(parseWaitingNotice({ window: "小乙", kind: "input", detail: "甲".repeat(700) })?.detail ?? "")].length, 600);
});

Deno.test("不合格的回 null", () => {
  for (const b of [null, 1, {}, { window: "", kind: "input" }, { window: "\n", kind: "input" }, { window: "乙".repeat(61), kind: "input" }, { window: "小乙", kind: "nope" }, { window: "小乙", kind: "input", detail: 1 }, { window: 1, kind: "input" }]) {
    assertEquals(parseWaitingNotice(b), null);
  }
});

Deno.test("login：只收視窗名，內容與工具名都丟掉", () => {
  assertEquals(parseWaitingNotice({ window: " asn雯 ", kind: "login", detail: "x", tool: "Bash" }), { window: "asn雯", kind: "login", detail: null, tool: null });
  assertEquals(parseWaitingNotice({ window: "", kind: "login" }), null);
});

Deno.test("login（#594）：pi 的只多收哪一家，錯誤原文丟掉；不是 pi 的照舊", () => {
  assertEquals(parseWaitingNotice({ window: "小派", kind: "login", detail: "anthropic", tool: "pi" }), { window: "小派", kind: "login", detail: "anthropic", tool: "pi" });
  assertEquals(parseWaitingNotice({ window: "小派", kind: "login", detail: "invalid_grant: Refresh token expired", tool: "pi" }), { window: "小派", kind: "login", detail: null, tool: "pi" });
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "login", detail: "anthropic" }), { window: "asn雯", kind: "login", detail: null, tool: null });
});

Deno.test("login（#9185）：共用登入的三家收是哪一家和幾位，別的字丟掉", () => {
  for (const tool of ["codex", "gemini", "grok"]) {
    assertEquals(parseWaitingNotice({ window: "小吉", kind: "login", detail: "3", tool }), { window: "小吉", kind: "login", detail: "3", tool });
    for (const detail of ["0", "03", "1000", "-1", "三", "not logged in", null]) {
      assertEquals(parseWaitingNotice({ window: "小吉", kind: "login", detail, tool }), { window: "小吉", kind: "login", detail: null, tool });
    }
  }
  assertEquals(parseWaitingNotice({ window: "小吉", kind: "login", detail: "3", tool: "bash" }), { window: "小吉", kind: "login", detail: null, tool: null });
});

Deno.test("stuck_prompt（#2256）：收畫面片段（換行留著、控制字元換空白、限 600 字），工具名（不是畫面代號）丟掉", () => {
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "stuck_prompt", detail: "Do you want to proceed?\n ❯ 1. Yes\u001b[0m\n   2. No", tool: "Bash" }), { window: "asn雯", kind: "stuck_prompt", detail: "Do you want to proceed?\n ❯ 1. Yes [0m\n   2. No", tool: null });
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "stuck_prompt" }), { window: "asn雯", kind: "stuck_prompt", detail: null, tool: null });
  assertEquals([...(parseWaitingNotice({ window: "asn雯", kind: "stuck_prompt", detail: "甲".repeat(700) })?.detail ?? "")].length, 600);
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "stuck_prompt", detail: 1 }), null);
});

Deno.test("stuck_prompt（#5059）：tool 只收停住的畫面代號，其餘丟掉", () => {
  for (const tool of ["trust", "external_imports", "question", "question_view", "plan_approval", "attention"]) {
    assertEquals(parseWaitingNotice({ window: "asn雯", kind: "stuck_prompt", detail: "x", tool })?.tool, tool);
  }
  for (const tool of ["permission", "switch_model", "Bash", "trust ", "TRUST", 1, null, undefined]) {
    assertEquals(parseWaitingNotice({ window: "asn雯", kind: "stuck_prompt", detail: "x", tool })?.tool, null, String(tool));
  }
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "input", tool: "trust" })?.tool, null);
});

Deno.test("forward_stuck：只收固定的原因代號與 1～2 位數字的次數，其餘丟掉", () => {
  assertEquals(parseWaitingNotice({ window: "T-收發室", kind: "forward_stuck", detail: "frame", tool: "3" }), { window: "T-收發室", kind: "forward_stuck", detail: "frame", tool: "3" });
  assertEquals(parseWaitingNotice({ window: "T-收發室", kind: "forward_stuck_manual", detail: "wrong_to", tool: "3" })?.kind, "forward_stuck_manual");
  assertEquals(parseWaitingNotice({ window: "T-收發室", kind: "forward_stuck", detail: "信件內文：機密", tool: "rm -rf /" }), { window: "T-收發室", kind: "forward_stuck", detail: null, tool: null });
  assertEquals(parseWaitingNotice({ window: "T-收發室", kind: "forward_stuck", detail: "frame", tool: "123" })?.tool, null);
});

Deno.test("partner_down（#3157）：電腦端從沒寄過、已拿掉，送來一律不收", () => {
  for (const tool of ["3", undefined]) assertEquals(parseWaitingNotice({ window: "asn雯", kind: "partner_down", tool }), null);
  assertEquals(parseWaitingNotice({ partner_id: "p_0123456789abcdef0123", kind: "partner_down", tool: "2" }), null);
});

Deno.test("account_continued／account_stuck（#2725）：收得下，但什麼內容都不帶進後台", () => {
  for (const kind of ["account_continued", "account_stuck"]) {
    assertEquals(parseWaitingNotice({ window: "asn雯", kind, detail: "Started as someone", tool: "Bash" }), { window: "asn雯", kind, detail: null, tool: null });
    assertEquals(parseWaitingNotice({ window: "", kind }), null);
  }
});

Deno.test("handoff_wait（#1908）：detail 只收 1～4 位數字（已等分鐘）、tool 只收 1～3 位數字（子代理件數），自由文字丟掉", () => {
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "handoff_wait", detail: "25", tool: "3" }), { window: "asn雯", kind: "handoff_wait", detail: "25", tool: "3" });
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "handoff_wait", detail: "25" }), { window: "asn雯", kind: "handoff_wait", detail: "25", tool: null });
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "handoff_wait", detail: "很久\n以後", tool: "Bash" }), { window: "asn雯", kind: "handoff_wait", detail: null, tool: null });
  assertEquals(parseWaitingNotice({ window: "asn雯", kind: "handoff_wait", detail: "12345", tool: "1234" }), { window: "asn雯", kind: "handoff_wait", detail: null, tool: null });
  assertEquals(parseWaitingNotice({ window: "", kind: "handoff_wait", detail: "5" }), null);
});
