import { assertEquals } from "jsr:@std/assert@1";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";
import { type GroupDeps, handleGroupAction } from "./groups.ts";
import { ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT } from "./card_quota.ts";

const deps = (reply: unknown): RoomDeps => ({
  rpc: () => Promise.resolve({ data: reply, error: null }),
  ring: () => Promise.resolve(), rosterHas: () => Promise.resolve(true),
});
const read = (reply: unknown) => handleNodeRoomAction(deps(reply), { id: "H" }, "room_read", { room: "g1" });

Deno.test("#5898 讀群組：後台帶了受邀者對每個 AI 的張數就原樣轉給畫面", async () => {
  const cards = [{ ai: "w~網站夥伴", name: "網站夥伴", ask: 9, exec: 3 }, { ai: "w~另一位", name: "另一位", ask: 10, exec: 0 }];
  const r = await read({ messages: [], last_seq: 3, key: "~u:x", my_cards: cards });
  assertEquals([r.status, r.body.my_cards], [200, cards]);
  assertEquals((await read({ messages: [], last_seq: 3, key: "~u:x", my_cards: [] })).body.my_cards, [], "邀請人沒有 AI 在群組裡");
});

Deno.test("#5898 讀群組：沒有張數時回應裡沒有 my_cards", async () => {
  for (const my_cards of [undefined, null, 5, "x", { ask: 9, exec: 3 }]) {
    const r = await read({ messages: [], last_seq: 3, key: "~u:x", my_cards });
    assertEquals("my_cards" in r.body, false, String(my_cards));
  }
});

Deno.test("#5898 讀群組：還沒建立、主人也沒設預設的（後台回空），補上預設張數；有值的不動", async () => {
  const r = await read({ messages: [
    { seq: 1, body: "a", from_ask_cards: null, from_exec_cards: null },
    { seq: 2, body: "b", from_ask_cards: 4, from_exec_cards: 0 },
    { seq: 3, body: "c" },
  ], last_seq: 3, key: "W~網站夥伴", my_cards: [{ ai: "x", name: "設計師", ask: null, exec: 2 }] });
  const ms = r.body.messages as Record<string, unknown>[];
  assertEquals(ms.map((m) => [m.from_ask_cards, m.from_exec_cards]), [[ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT], [4, 0], [undefined, undefined]]);
  assertEquals("from_ask_cards" in ms[2], false, "沒有張數的訊息不多帶欄位");
  assertEquals(r.body.my_cards, [{ ai: "x", name: "設計師", ask: ASK_CARDS_DEFAULT, exec: 2 }]);
});

const U = "11111111-1111-1111-1111-111111111111";
const notes = (reply: unknown) => handleGroupAction({
  rpc: () => Promise.resolve({ data: reply, error: null }),
  ring: () => Promise.resolve(),
  signedUser: () => Promise.resolve(U),
  sha256Hex: () => Promise.resolve("0".repeat(64)),
  newCode: () => "abcdefghijklmnopqrstuvwx",
} as GroupDeps, { id: "H" }, "group_note_list", { room: "g1" });

Deno.test("#5898 主人讀受邀者清單：對方還沒用過、主人也沒設預設（後台回空），補上預設張數；有值的不動", async () => {
  const r = await notes({ notes: [
    { member: "~u:a", name: "小美", cards: [{ ai: "w~網站夥伴", partner_id: "p1", ask: null, exec: null }, { ai: "w~另一位", partner_id: "p2", ask: 4, exec: 0 }] },
    { member: "~u:b", name: "阿明", cards: [] },
    { member: "~u:c", name: "舊資料" },
  ] });
  assertEquals(r.status, 200);
  const ns = r.body.notes as Record<string, unknown>[];
  assertEquals(ns[0].cards, [
    { ai: "w~網站夥伴", partner_id: "p1", ask: ASK_CARDS_DEFAULT, exec: EXEC_CARDS_DEFAULT },
    { ai: "w~另一位", partner_id: "p2", ask: 4, exec: 0 },
  ]);
  assertEquals(ns[1].cards, []);
  assertEquals("cards" in ns[2], false, "沒有張數的成員不多帶欄位");
  assertEquals((await notes({ notes: [] })).body, { notes: [] });
});
