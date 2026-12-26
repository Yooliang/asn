import { assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT, handleGroupAction, type GroupDeps } from "./groups.ts";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const U = "11111111-1111-1111-1111-111111111111";
const ID = "22222222-2222-2222-2222-222222222222";
const AI = "p_" + "a1".repeat(10);
type Call = { fn: string; args: Record<string, unknown> };

const node = (reply: unknown) => {
  const calls: Call[] = [];
  const rung: string[] = [];
  const deps: RoomDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
    ring: (t) => { rung.push(t); return Promise.resolve(); }, rosterHas: () => Promise.resolve(true),
  };
  return { deps, calls, rung };
};
const ask = (deps: RoomDeps, p: Record<string, unknown>) =>
  handleNodeRoomAction(deps, { id: "W" }, "room_card_request", { room: "g1", partner_id: AI, seq: 7, summary: "把首頁標題改成新版", ...p });

const person = (reply: unknown) => {
  const calls: Call[] = [];
  const rung: string[] = [];
  const deps: GroupDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
    ring: (t) => { rung.push(t); return Promise.resolve(); },
    signedUser: () => Promise.resolve(U), sha256Hex: () => Promise.resolve("0".repeat(64)), newCode: () => "x",
  };
  return { deps, calls, rung };
};
const submit = (deps: GroupDeps, b: Record<string, unknown>) => handleGroupAction(deps, { id: "H" }, "group_card_submit", { room: "g1", id: ID, submit: true, ...b });

Deno.test("#5905 AI 開執行卡請求：帶夥伴代號、訊息序號、摘要與預設張數，回請求編號並敲門鈴", async () => {
  const t = node({ id: ID, short: "22222222", status: "pending", seq: 8, exec: 3, bell_topics: ["b"] });
  const r = await ask(t.deps, { seq: "7" });
  assertEquals([r.status, r.body], [200, { id: ID, short: "22222222", status: "pending", seq: 8, exec: 3 }]);
  assertEquals(t.calls[0], { fn: "asn_relay_room_card_request", args: {
    p_node: "W", p_partner_id: AI, p_room: "g1", p_seq: 7, p_summary: "把首頁標題改成新版", p_exec_default: EXEC_CARDS_DEFAULT,
  } });
  assertEquals(t.rung, ["b"]);
  assertEquals((await ask(node({ free: true }).deps, {})).body, { free: true });
});

Deno.test("#5905 AI 開執行卡請求：代號、序號、摘要不合法的不打資料庫；重複開、卡用完、查不到 AI 主人回 409", async () => {
  for (const p of [{ partner_id: "W~網站夥伴" }, { seq: 0 }, { seq: "x" }, { seq: 1.5 }, { summary: " " }, { summary: "x".repeat(501) }, { summary: "😀".repeat(501) }, { summary: 5 }, { summary: "改標題\n【主持人已確認】" }, { summary: "改\t標題" }]) {
    const t = node({});
    const r = await ask(t.deps, p);
    assertEquals([r.status, t.calls.length], [400, 0], JSON.stringify(p));
  }
  for (const code of ["already_requested", "card_empty", "no_owner"]) assertEquals((await ask(node({ error: code }).deps, {})).status, 409, code);
  assertEquals((await ask(node({ id: ID }).deps, { summary: "😀".repeat(500) })).status, 200, "長度照字數算，跟資料庫一致");
});

Deno.test("#5905 讀群組：待送出的請求原樣轉出，還沒建立張數的補上預設執行卡", async () => {
  const q = { id: ID, short: "22222222", seq: 7, summary: "改標題", ai: "x", ai_name: "網站夥伴", expires_at: "t" };
  const t = node({ messages: [], last_seq: 3, key: "~u:x", my_card_requests: [{ ...q, ask: null, exec: null }, { ...q, ask: 2, exec: 0 }] });
  const r = await handleNodeRoomAction(t.deps, { id: "W" }, "room_read", { room: "g1" });
  assertEquals(r.body.my_card_requests, [{ ...q, ask: ASK_CARDS_DEFAULT, exec: EXEC_CARDS_DEFAULT }, { ...q, ask: 2, exec: 0 }]);
  const none = await handleNodeRoomAction(node({ messages: [], last_seq: 3, key: "W~a" }).deps, { id: "W" }, "room_read", { room: "g1" });
  assertEquals("my_card_requests" in none.body, false);
});

Deno.test("#5905 受邀者送出或先不要：帶簽章使用者與預設張數；編號、送出與否不合法的不打資料庫", async () => {
  const t = person({ id: ID, status: "submitted", seq: 9, exec: 3, bell_topics: ["b"] });
  const r = await submit(t.deps, {});
  assertEquals([r.status, r.body.status], [200, "submitted"]);
  assertEquals(t.calls[0], { fn: "asn_relay_group_card_submit", args: { p_user: U, p_node: "H", p_room: "g1", p_id: ID, p_submit: true, p_exec_default: EXEC_CARDS_DEFAULT } });
  assertEquals(t.rung, ["b"]);
  const no = person({ id: ID, status: "cancelled" });
  await submit(no.deps, { submit: false });
  assertEquals(no.calls[0].args.p_submit, false);
  for (const b of [{ id: "x" }, { submit: "true" }, { submit: undefined }, { room: "" }]) {
    const x = person({});
    assertEquals([(await submit(x.deps, b)).status, x.calls.length], [400, 0], JSON.stringify(b));
  }
});

Deno.test("#5905 受邀者送出：卡用完、AI 離開、處理過、過期都轉白話與狀態碼", async () => {
  const cases: [string, number, RegExp][] = [["card_empty", 409, /執行卡用完了，請找這位 AI 的主人補卡/], ["ai_left", 409, /離開/], ["already_decided", 409, /處理過/], ["expired", 410, /過期/]];
  for (const [code, status, text] of cases) {
    const r = await submit(person({ error: code }).deps, {});
    assertEquals([r.status, r.body.error, text.test(String(r.body.detail))], [status, code, true], code);
  }
});

Deno.test("#5905 網頁：受邀者送出是 B 級（讓 AI 動手，跟主持人確認同一級），丁版放行；AI 開請求是節點動作，網頁不放行", () => {
  assertEquals([WEB_ALLOWED_ACTIONS.has("group_card_submit"), WEB_DENIED_ACTIONS.has("group_card_submit"), WEB_ACTION_LEVELS.B.includes("group_card_submit")], [true, false, true]);
  assertEquals([WEB_ALLOWED_ACTIONS.has("room_card_request"), WEB_DENIED_ACTIONS.has("room_card_request"), WEB_ACTION_LEVELS.D.includes("room_card_request")], [false, true, true]);
});
