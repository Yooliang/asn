import { assertEquals } from "jsr:@std/assert@1";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";
import { ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT } from "./card_quota.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const me = { id: "H" };
type Call = { fn: string; args: Record<string, unknown> };
const deps = (calls: Call[], reply: unknown, rung: string[] = []): RoomDeps => ({
  rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
  ring: (t) => { rung.push(t); return Promise.resolve(); }, rosterHas: () => Promise.resolve(true),
});
const PID = "p_" + "a".repeat(20);
const use = (d: RoomDeps, p: Record<string, unknown>) => handleNodeRoomAction(d, me, "room_card_use", { room: "g1", partner_id: PID, ...p });

Deno.test("#5897 扣卡：要帶夥伴編號（不用視窗名）、卡別只能 ask／exec、序號是正整數；不合法的不打資料庫", async () => {
  const calls: Call[] = [];
  const d = deps(calls, { remaining: 9 });
  for (const partner_id of [undefined, "財務", "p_123", PID + "0"]) {
    const r = await handleNodeRoomAction(d, me, "room_card_use", { room: "g1", as_agent: "財務", partner_id, seq: 3, kind: "ask" });
    assertEquals([r.status, r.body.error], [400, "bad_partner_id"], String(partner_id));
  }
  for (const p of [{ seq: 3, kind: "x" }, { seq: 3 }, { seq: 0, kind: "ask" }, { seq: -1, kind: "ask" }, { seq: 1.5, kind: "ask" }, { seq: "abc", kind: "ask" }, { kind: "exec" }]) {
    assertEquals((await use(d, p)).status, 400, JSON.stringify(p));
  }
  assertEquals(calls.length, 0);
});

Deno.test("#5897 扣卡：帶預設張數給資料庫建新的一份；成功回剩幾張、不敲門鈴（紀錄只給 AI 看）；網址參數的序號字串也收", async () => {
  const calls: Call[] = [];
  const rung: string[] = [];
  const r = await use(deps(calls, { remaining: 9, bell_topics: ["b1", "b2"] }, rung), { seq: "12", kind: "ask" });
  assertEquals([r.status, r.body], [200, { remaining: 9 }]);
  assertEquals(calls[0], { fn: "asn_relay_room_card_use", args: {
    p_node: "H", p_partner_id: PID, p_room: "g1", p_seq: 12, p_kind: "ask", p_ask_default: ASK_CARDS_DEFAULT, p_exec_default: EXEC_CARDS_DEFAULT,
  } });
  assertEquals([ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT], [10, 3]);
  assertEquals(rung, []);
  const again = await use(deps([], { remaining: 9, repeat: true }), { seq: 12, kind: "exec" });
  assertEquals([again.status, again.body], [200, { remaining: 9, repeat: true }]);
});

Deno.test("#5897 扣卡：問的人是 AI 的主人，回免扣、不敲門鈴", async () => {
  const rung: string[] = [];
  const r = await use(deps([], { free: true, bell_topics: ["b1"] }, rung), { seq: 3, kind: "ask" });
  assertEquals([r.status, r.body, rung], [200, { free: true }, []]);
});

Deno.test("#5897 扣卡：用完回 409 card_empty；問的人已離開回 403 forbidden；找不到那則回 404", async () => {
  for (const [code, status] of [["card_empty", 409], ["forbidden", 403], ["not_member", 403], ["not_found", 404]] as const) {
    const r = await use(deps([], { error: code }), { seq: 3, kind: "ask" });
    assertEquals([r.status, r.body.error], [status, code], code);
  }
});

Deno.test("#5897 扣卡只給 AI 的設備：網頁路線列 D 級、在拒絕清單", () => {
  assertEquals(WEB_ACTION_LEVELS.D.includes("room_card_use"), true);
  assertEquals(WEB_DENIED_ACTIONS.has("room_card_use"), true);
  assertEquals(WEB_ALLOWED_ACTIONS.has("room_card_use"), false);
});
