import { assertEquals } from "jsr:@std/assert@1";
import type { RpcFn } from "./account_me.ts";
import { parseRecipientQuota, recipientQuota, type RecipientQuota, withRecipientQuota } from "./recipient_quota.ts";

const UNKNOWN: RecipientQuota = { state: "unknown", window: null, resets_at: null, read_at: null };

Deno.test("parseRecipientQuota：沒有（寄給本人等）回 null；四種狀態照原樣；形狀不對一律當查不到", () => {
  assertEquals(parseRecipientQuota(null), null);
  assertEquals(parseRecipientQuota({ state: "exhausted", window: "weekly", resets_at: "2026-12-20T00:00:00Z", read_at: "2026-12-19T11:55:00Z" }), { state: "exhausted", window: "weekly", resets_at: "2026-12-20T00:00:00Z", read_at: "2026-12-19T11:55:00Z" });
  assertEquals(parseRecipientQuota({ state: "ok", window: null, resets_at: null, read_at: "2026-12-19T11:55:00Z" })?.state, "ok");
  for (const v of ["x", 1, { state: "boom" }, { state: 1 }, {}]) assertEquals(parseRecipientQuota(v), UNKNOWN, JSON.stringify(v));
});

Deno.test("parseRecipientQuota：只留四個欄位，多出來的（信箱、方案）一律丟掉", () => {
  const q = parseRecipientQuota({ state: "ok", window: null, resets_at: null, read_at: null, email: "a@x.tw", plan: "max" });
  assertEquals(Object.keys(q as object).sort(), ["read_at", "resets_at", "state", "window"]);
});

Deno.test("recipientQuota：用寄件節點與信的 id 問資料庫；出錯只當查不到，不丟例外", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const ok: RpcFn = (fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: { state: "exhausted", window: "weekly", resets_at: "2026-12-20T00:00:00Z", read_at: "2026-12-19T11:55:00Z" }, error: null }); };
  assertEquals((await recipientQuota(ok, "N1", "m1"))?.state, "exhausted");
  assertEquals(calls, [["asn_relay_sent_quota", { p_from_node: "N1", p_msg_id: "m1" }]]);
  const bad: RpcFn = () => Promise.resolve({ data: null, error: { message: "boom" } });
  assertEquals(await recipientQuota(bad, "N1", "m1"), UNKNOWN);
  const thrown: RpcFn = () => Promise.reject(new Error("down"));
  assertEquals(await recipientQuota(thrown, "N1", "m1"), UNKNOWN);
  const none: RpcFn = () => Promise.resolve({ data: null, error: null });
  assertEquals(await recipientQuota(none, "N1", "m1"), null);
});

Deno.test("recipientQuota：資料庫太慢（逾時）就不帶額度，不拖住寄信回應", async () => {
  const slow: RpcFn = () => new Promise(() => {});
  assertEquals(await recipientQuota(slow, "N1", "m1", 20), null);
});

Deno.test("withRecipientQuota：沒有額度就原樣回，有才加 recipient_quota，信的 id 不動", () => {
  assertEquals(withRecipientQuota({ id: "m1" }, null), { id: "m1" });
  assertEquals(withRecipientQuota({ id: "m1" }, UNKNOWN), { id: "m1", recipient_quota: UNKNOWN });
});
