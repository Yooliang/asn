import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { parseMuxDownNotice } from "./mux_down_notice.ts";

Deno.test("只收夥伴數和有沒有接回，多的欄位丟掉", () => {
  assertEquals(parseMuxDownNotice({ count: 2, resumed: true }), { count: 2, resumed: true });
  assertEquals(parseMuxDownNotice({ count: 100, resumed: false, names: ["小乙"], body: "x" }), { count: 100, resumed: false });
  assertEquals(parseMuxDownNotice({ count: 1, resumed: false }), { count: 1, resumed: false });
  assertEquals(parseMuxDownNotice({ count: 0, resumed: false }), { count: 0, resumed: false }, "0＝服務裡沒有夥伴");
});

Deno.test("t2736 夥伴自己當掉：筆數和人數一樣才帶名字，壞的名字留空位、其餘照收", () => {
  assertEquals(parseMuxDownNotice({ count: 2, resumed: true, names: ["甲", "乙"] }), { count: 2, resumed: true, names: ["甲", "乙"] });
  for (const bad of ["", 1, "x".repeat(65), null]) assertEquals(parseMuxDownNotice({ count: 2, resumed: true, names: ["甲", bad] }), { count: 2, resumed: true, names: ["甲", ""] });
  for (const names of [["甲"], "甲乙", null, ["甲", "乙", "丙"]]) assertEquals(parseMuxDownNotice({ count: 2, resumed: true, names }), { count: 2, resumed: true });
  assertEquals(parseMuxDownNotice({ count: 0, resumed: true, names: [] }), { count: 0, resumed: true });
});

Deno.test("不合格的回 null", () => {
  const bad = [null, 1, "x", {}, { count: 2 }, { resumed: true }, { count: 101, resumed: true }, { count: -1, resumed: true }, { count: 1.5, resumed: true }, { count: "2", resumed: true }, { count: 2, resumed: "true" }, { count: 2, resumed: null }];
  for (const b of bad) assertEquals(parseMuxDownNotice(b), null);
});

import { parseMuxResumeNotice } from "./mux_down_notice.ts";

Deno.test("t1818 接回結果：人數對得上才收，名字是字串", () => {
  assertEquals(parseMuxResumeNotice({ count: 3, resumed: 2, failed: ["丙"] }), { count: 3, resumed: 2, failed: ["丙"] });
  assertEquals(parseMuxResumeNotice({ count: 2, resumed: 2, failed: [], reason: "x" }), { count: 2, resumed: 2, failed: [] });
});

Deno.test("t2736 接回結果：夥伴自己當掉帶原因和接回的名字，沒聽過的原因不帶", () => {
  assertEquals(parseMuxResumeNotice({ count: 2, resumed: 1, failed: ["乙"], cause: "crash", resumed_names: ["甲"], reasons: [] }), { count: 2, resumed: 1, failed: ["乙"], cause: "crash", resumedNames: ["甲"] });
  assertEquals(parseMuxResumeNotice({ count: 1, resumed: 1, failed: [], cause: "other", resumed_names: ["甲"] }), { count: 1, resumed: 1, failed: [] });
});

Deno.test("t1818 接回結果：不合格的回 null", () => {
  const bad = [null, {}, { count: 0, resumed: 0, failed: [] }, { count: 2, resumed: 3, failed: [] }, { count: 3, resumed: 2, failed: [] }, { count: 2, resumed: 1, failed: [1] }, { count: 2, resumed: 1, failed: [""] }, { count: 2, resumed: 1, failed: ["x".repeat(65)] }, { count: 2, resumed: 1, failed: "丙" }, { count: 101, resumed: 100, failed: ["a"] }];
  for (const b of bad) assertEquals(parseMuxResumeNotice(b), null);
});

import { COMPACT_KINDS, parseCompactNotice } from "./mux_down_notice.ts";

Deno.test("t1852 壓縮交接通知：合法的各種結果種類", () => {
  assertEquals(parseCompactNotice({ window: "小悠", count: 3, kind: "auto", pct: 62 }), { window: "小悠", count: 3, kind: "auto", reason: null, pct: 62 });
  assertEquals(parseCompactNotice({ window: "asn真", count: 3, kind: "remind_quota", reason: "5 小時", pct: 8 }), { window: "asn真", count: 3, kind: "remind_quota", reason: "5 小時", pct: 8 });
  assertEquals(parseCompactNotice({ window: "a", count: 100, kind: "remind_quota", reason: "每週", pct: null }), { window: "a", count: 100, kind: "remind_quota", reason: "每週", pct: null });
  assertEquals(parseCompactNotice({ window: "調查員", count: 4, kind: "remind_unknown" }), { window: "調查員", count: 4, kind: "remind_unknown", reason: null, pct: null });
  assertEquals(parseCompactNotice({ window: "小悠", count: 1, kind: "remind_off", pct: 0 }), { window: "小悠", count: 1, kind: "remind_off", reason: null, pct: 0 });
  assertEquals(parseCompactNotice({ window: " 小悠 ", count: 2, kind: "remind_failed" }), { window: "小悠", count: 2, kind: "remind_failed", reason: null, pct: null });
  assertEquals(parseCompactNotice({ window: "x".repeat(64), count: 2, kind: "auto" })?.window?.length, 64);
});

Deno.test("t1852 壓縮交接通知：不合格的回 null", () => {
  const ok = { window: "小悠", count: 3, kind: "auto" };
  const bad: unknown[] = [
    null, 1, "x", [], {},
    { ...ok, kind: "other" }, { ...ok, kind: "" }, { ...ok, kind: 1 }, { window: "小悠", count: 3 },
    { ...ok, window: "" }, { ...ok, window: "   " }, { ...ok, window: "x".repeat(65) }, { ...ok, window: "a\nb" }, { ...ok, window: "a\u0000b" }, { ...ok, window: 5 },
    { ...ok, count: 0 }, { ...ok, count: 101 }, { ...ok, count: -1 }, { ...ok, count: 1.5 }, { ...ok, count: "3" },
    { ...ok, pct: -1 }, { ...ok, pct: 101 }, { ...ok, pct: 50.5 }, { ...ok, pct: "8" },
    { ...ok, kind: "remind_quota" }, { ...ok, kind: "remind_quota", reason: "每月" }, { ...ok, reason: "5 小時" },
    { ...ok, extra: "x" }, { ...ok, body: "hi" },
  ];
  for (const b of bad) assertEquals(parseCompactNotice(b), null, JSON.stringify(b));
});

Deno.test("t2705 壓縮交接通知：n（設定的次數）放行，沒帶就沒有這個鍵；新的失敗種類只有一種 remind_failed_retry", () => {
  // 新版電腦（橋）每封信都帶 n：打到舊 Edge 會因為多出的欄位被擋（400），所以 allowed 要有 n
  assertEquals(parseCompactNotice({ window: "小悠", count: 16, kind: "auto", pct: 62, n: 2 }), { window: "小悠", count: 16, kind: "auto", reason: null, pct: 62, n: 2 });
  assertEquals(parseCompactNotice({ window: "小悠", count: 3, kind: "remind_failed_retry", n: 3 }), { window: "小悠", count: 3, kind: "remind_failed_retry", reason: null, pct: null, n: 3 });
  assertEquals(parseCompactNotice({ window: "小悠", count: 5, kind: "remind_failed_retry", n: 10 }), { window: "小悠", count: 5, kind: "remind_failed_retry", reason: null, pct: null, n: 10 });
  assertEquals([...COMPACT_KINDS], ["auto", "auto_noshow", "remind_quota", "remind_unknown", "remind_no_balance", "remind_off", "remind_failed", "remind_failed_retry"], "種類清單只有這八種：每一輪叫了沒成功只有 remind_failed_retry 一種信；auto_noshow 是舊視窗關了、新視窗沒確認到（#3065）");
  assertEquals(parseCompactNotice({ window: "小悠", count: 3, kind: "remind_failed" }), { window: "小悠", count: 3, kind: "remind_failed", reason: null, pct: null }, "舊版電腦不帶 n：輸出沒有 n 這個鍵");
  assertEquals(parseCompactNotice({ window: "小悠", count: 3, kind: "remind_failed", n: null }), { window: "小悠", count: 3, kind: "remind_failed", reason: null, pct: null }, "null 當沒帶");
  assertEquals(parseCompactNotice({ window: "小悠", count: 3, kind: "auto", n: 1 })?.n, 1);
  assertEquals(parseCompactNotice({ window: "小悠", count: 3, kind: "auto", n: 100 })?.n, 100);
});

Deno.test("t2705 relay/index.ts：compact_notice 有帶 n 才傳 p_n，節點仍取自金鑰，原本的 p_partner_id 照舊", () => {
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");
  const line = src.split("\n").find((l) => l.includes('db.rpc("asn_relay_compact_notice"')) ?? "";
  assertEquals(line.includes("p_node: me.id"), true);
  assertEquals(line.includes("...(p.n !== undefined ? { p_n: p.n } : {})"), true, "新版電腦帶的 n 要轉給資料庫，不然信裡寫不出設定的次數");
  assertEquals(line.includes("...(p.partner_id ? { p_partner_id: p.partner_id } : {})"), true);
});

Deno.test("t2705 壓縮交接通知：n 不合格的回 null；失敗種類的其他規則照舊", () => {
  const ok = { window: "小悠", count: 3, kind: "remind_failed_retry" };
  const bad: unknown[] = [
    { ...ok, n: 0 }, { ...ok, n: 101 }, { ...ok, n: -3 }, { ...ok, n: 2.5 }, { ...ok, n: "3" }, { ...ok, n: true },
    { ...ok, reason: "5 小時" }, { ...ok, kind: "remind_failed", reason: "每週" }, // 只有 remind_quota 才能帶原因
    { ...ok, kind: "remind_failed_final" }, // 「試滿不再試」那一種已經沒有了
    { ...ok, kind: ["remind_failed", "again"].join("_") }, // 「第 3 次還沒成功」那一種也沒有了：失敗信一輪一封、只有一種（用組字寫，免得整個 repo 查得到那個舊名字）
    { ...ok, nn: 3 },
  ];
  for (const b of bad) assertEquals(parseCompactNotice(b), null, JSON.stringify(b));
});

Deno.test("#2498 接回結果：被改回存檔名的名字只收合規的字串、沒有就不多欄位", () => {
  assertEquals(parseMuxResumeNotice({ count: 2, resumed: 2, failed: [], renamed: ["乙"] }), { count: 2, resumed: 2, failed: [], renamed: ["乙"] });
  assertEquals(parseMuxResumeNotice({ count: 2, resumed: 2, failed: [], renamed: ["乙", "", 3, "長".repeat(65)] }), { count: 2, resumed: 2, failed: [], renamed: ["乙"] });
  assertEquals(parseMuxResumeNotice({ count: 2, resumed: 2, failed: [], renamed: [] }), { count: 2, resumed: 2, failed: [] });
  assertEquals(parseMuxResumeNotice({ count: 2, resumed: 2, failed: [], renamed: "乙" }), { count: 2, resumed: 2, failed: [] });
  assertEquals(parseMuxResumeNotice({ count: 2, resumed: 2, failed: [], renamed: Array.from({ length: 101 }, () => "乙") }), { count: 2, resumed: 2, failed: [] });
});

import { handleMuxResumeNotice } from "./mux_down_notice.ts";

Deno.test("#2498 接回結果：有被改回的名字才把 p_renamed 交給資料庫函式", async () => {
  const calls: Record<string, unknown>[] = [];
  const rpc = (_fn: string, args: Record<string, unknown>) => { calls.push(args); return Promise.resolve({ data: { ok: true, notify: "sent" }, error: null }); };
  await handleMuxResumeNotice({ rpc }, { id: "H" }, { count: 2, resumed: 2, failed: [], renamed: ["乙"] });
  await handleMuxResumeNotice({ rpc }, { id: "H" }, { count: 2, resumed: 2, failed: [] });
  assertEquals(calls[0].p_renamed, ["乙"]);
  assertEquals("p_renamed" in calls[1], false);
});
