// #3066 對話系統小字：只收夥伴編號與代碼，節點用金鑰所屬那一台；敲回傳的鈴、不推播。
import { assertEquals } from "jsr:@std/assert@1";
import { handleChatNote } from "./chat_note.ts";
import { WEB_DENIED_ACTIONS } from "./web_session.ts";

const PID = "p_0123456789abcdef0123";
function deps(data: unknown, error: unknown = null) {
  const calls: unknown[] = [], rung: string[] = [];
  return { calls, rung, d: { rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data, error }; }, ring: async (t: string) => { rung.push(t); } } };
}

Deno.test("t3066 只帶夥伴編號與代碼進資料庫；用戶端多給的節點、寄件名、內文不看；敲回傳的鈴", async () => {
  const x = deps({ ok: true, notify: "sent", bell_topics: ["b1", "b1", "b2"] });
  const r = await handleChatNote(x.d, "H", { partner_id: PID, code: "handover_noshow", node: "W", from_agent: "冒名", body: "別的字" });
  assertEquals(r, { status: 200, body: { ok: true, notify: "sent" } });
  assertEquals(x.calls, [{ fn: "asn_relay_chat_note", args: { p_node: "H", p_partner_id: PID, p_code: "handover_noshow" } }]);
  assertEquals(x.rung, ["b1", "b2"]);
});

Deno.test("t3163 寄出的那則編號原樣帶回；沒寄出的不帶", async () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const ok = await handleChatNote(deps({ ok: true, notify: "sent", id }).d, "H", { partner_id: PID, code: "op_failed" });
  assertEquals(ok.body, { ok: true, notify: "sent", id });
  const no = await handleChatNote(deps({ ok: true, notify: "rate_limited", id }).d, "H", { partner_id: PID, code: "op_failed" });
  assertEquals(no.body, { ok: true, notify: "rate_limited" });
});

Deno.test("t3066 網頁不能叫這個動作（電腦端用節點金鑰打的）", () => {
  assertEquals(WEB_DENIED_ACTIONS.has("chat_note"), true);
});

Deno.test("t3066 格式不對不進資料庫；資料庫的錯照實回", async () => {
  for (const bad of [null, [], { partner_id: PID }, { partner_id: "甲", code: "handover_ok" }, { partner_id: PID, code: "OK;" }]) {
    const x = deps({});
    assertEquals((await handleChatNote(x.d, "H", bad)).status, 400);
    assertEquals(x.calls.length, 0);
  }
  for (const [error, status] of [["forbidden", 403], ["not_found", 404], ["bad_request", 400]] as const) {
    assertEquals(await handleChatNote(deps({ error }).d, "H", { partner_id: PID, code: "handover_ok" }), { status, body: { error } });
  }
  assertEquals((await handleChatNote(deps(null, new Error("x")).d, "H", { partner_id: PID, code: "handover_ok" })).status, 500);
});

Deno.test("t9428 敲鈴時帶上那一則的編號，常駐連線才知道要通知誰；沒有編號的照舊只敲一聲", async () => {
  const run = async (data: Record<string, unknown>) => {
    const rung: unknown[][] = [];
    const ring = (...a: unknown[]) => { rung.push(a); return Promise.resolve(); };
    await handleChatNote({ ...deps(data).d, ring }, "H", { partner_id: PID, code: "handover_ok" });
    return rung;
  };
  const id = "11111111-2222-3333-4444-555555555555";
  assertEquals(await run({ ok: true, notify: "sent", id, bell_topics: ["b1", "b2"] }), [["b1", {}, { mail: id }], ["b2", {}, { mail: id }]]);
  assertEquals(await run({ ok: true, notify: "sent", bell_topics: ["b1"] }), [["b1", {}, undefined]]);
});
