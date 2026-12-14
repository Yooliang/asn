import { assert, assertEquals } from "jsr:@std/assert@1";
import { sanitizeInboxHold, sanitizeInboxHoldExtra, sanitizeInboxHoldKind } from "./inbox_hold.ts";

Deno.test("sanitizeInboxHoldKind：只認 auth；沒帶（舊版）、quota、亂值都是 null＝照舊當額度", () => {
  assertEquals(sanitizeInboxHoldKind("auth"), "auth");
  for (const v of [undefined, null, "quota", "AUTH", "", 1, true, {}, ["auth"]]) assertEquals(sanitizeInboxHoldKind(v), null, String(v));
});

Deno.test("sanitizeInboxHold：毫秒時間轉 ISO，null 是清掉，看不懂的當沒帶", () => {
  assertEquals(sanitizeInboxHold(1_800_000_000_000), "2027-01-15T08:00:00.000Z");
  assertEquals(sanitizeInboxHold(null), null);
  for (const bad of [undefined, "1800000000000", 0, -5, NaN, Infinity, {}, [], true, 9e15]) assertEquals(sanitizeInboxHold(bad), undefined, String(bad));
});

Deno.test("守門：relay 的 roster 動作在名單寫入之後才處理 inbox_hold_until，只呼叫 asn_relay_ 前綴函式、節點取自金鑰、失敗不擋名單", async () => {
  const src = (await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url))).replace(/\r\n/g, "\n");
  const i = src.indexOf('if (action === "roster"');
  const blk = src.slice(i, src.indexOf("// 節點改自己的顯示名", i));
  assert(blk.includes('db.rpc("asn_relay_set_inbox_hold", { p_node: me.id, p_until: hold, p_held: x.held, p_capped: x.capped, ...(kind ? { p_kind: kind } : {}) })'));
  assert(blk.includes("sanitizeInboxHoldKind(b.inbox_hold_kind)"), "種類只經清理函式");
  assert(blk.indexOf("asn_relay_set_inbox_hold") > blk.indexOf('db.rpc("asn_relay_roster"'), "名單先寫");
  const part = blk.slice(blk.indexOf('if ("inbox_hold_until" in b)'), blk.indexOf("syncNodeAuto"));
  assert(!part.includes("return json("), "收信暫停失敗不擋名單");
  assert(part.includes("hd?.notify === \"failed\"") && part.includes("console.warn(\"set_inbox_hold notify\""), "寄信失敗或被限流要記 warn");
});

Deno.test("sanitizeInboxHoldExtra：筆數 0～99999、旗標只認 true，設備名不收", () => {
  assertEquals(sanitizeInboxHoldExtra({ inbox_hold_computer: "偽造", inbox_hold_count: 7, inbox_hold_capped: true }), { held: 7, capped: true });
  assertEquals(sanitizeInboxHoldExtra({}), { held: 0, capped: false });
  assertEquals(sanitizeInboxHoldExtra({ inbox_hold_count: -1, inbox_hold_capped: "true" }), { held: 0, capped: false });
  assertEquals(sanitizeInboxHoldExtra({ inbox_hold_count: 1e9 }).held, 99999);
  assertEquals(sanitizeInboxHoldExtra({ inbox_hold_count: 1.5 }).held, 0);
});
