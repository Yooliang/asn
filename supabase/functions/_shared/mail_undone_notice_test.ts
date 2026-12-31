import { assertEquals } from "jsr:@std/assert@1";
import { parseMailUndoneNotice } from "./mail_undone_notice.ts";
import { relayCall } from "./relay_entry_testkit.ts";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const P = "p_" + "1".repeat(20);

Deno.test("mail_undone_notice：只收三種情況、件數、多久與夥伴編號，別的欄位不留", () => {
  assertEquals(parseMailUndoneNotice({ kind: "gave_up", count: 2, partner_id: P, body: "內文" }), { kind: "gave_up", count: 2, hours: null, partnerId: P });
  assertEquals(parseMailUndoneNotice({ kind: "no_reply", count: 1, hours: 2 }), { kind: "no_reply", count: 1, hours: 2, partnerId: null });
  for (const bad of [null, [], "x", {}, { kind: "other", count: 1 }, { kind: "gave_up", count: 0 }, { kind: "gave_up", count: 1.5 }, { kind: "gave_up", count: "1" }, { kind: "gave_up", count: 1, hours: 2 }, { kind: "behind", count: 1 }, { kind: "behind", count: 1, hours: 2161 }, { kind: "gave_up", count: 1, partner_id: "小明" }]) {
    assertEquals(parseMailUndoneNotice(bad), null, JSON.stringify(bad));
  }
});

const who = { tenant: "t", node: "nodeA" };
const entry = async (data: unknown, body: unknown) => {
  const calls: unknown[] = [], rung: string[] = [];
  const r = await relayCall({
    rpc: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve({ data: fn === "asn_relay_mail_undone_notice" ? data : null, error: null });
    },
    ring: (t) => Promise.resolve(void rung.push(t)),
  }, who, "mail_undone_notice", body);
  return { r, calls, rung };
};

Deno.test("mail_undone_notice：節點取自金鑰，參數原樣交給資料庫，門鈴去重逐一敲", async () => {
  const { r, calls, rung } = await entry({ ok: true, notify: "rate_limited", bell_topics: ["b1", "b1", ""] }, { kind: "behind", count: 3, hours: 168, partner_id: P, p_node: "別台" });
  assertEquals([r.status, r.body], [200, { ok: true, notify: "rate_limited" }]);
  assertEquals(calls, [["asn_relay_mail_undone_notice", { p_node: "nodeA", p_kind: "behind", p_count: 3, p_hours: 168, p_partner_id: P }]]);
  assertEquals(rung, ["b1"]);
});

Deno.test("mail_undone_notice：看不懂的不碰資料庫；資料庫拒絕照代碼回", async () => {
  const bad = await entry(null, { kind: "x" });
  assertEquals([bad.r.status, bad.calls.length], [400, 0]);
  assertEquals((await entry({ error: "forbidden" }, { kind: "gave_up", count: 1 })).r.status, 403);
  const gone = await entry({ error: "not_found" }, { kind: "gave_up", count: 1, partner_id: P });
  assertEquals([gone.r.status, gone.r.body], [400, { error: "not_found" }]);
});

Deno.test("mail_undone_notice：只給節點金鑰，網頁版不能呼叫", () => {
  assertEquals([WEB_DENIED_ACTIONS.has("mail_undone_notice"), WEB_ALLOWED_ACTIONS.has("mail_undone_notice")], [true, false]);
});
