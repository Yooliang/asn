import { assertEquals } from "jsr:@std/assert@1";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";

const deps = (reply: unknown): RoomDeps => ({
  rpc: () => Promise.resolve({ data: reply, error: null }),
  ring: () => Promise.resolve(), rosterHas: () => Promise.resolve(true),
});
const read = (reply: unknown) => handleNodeRoomAction(deps(reply), { id: "H" }, "room_read", { room: "g1" });

Deno.test("#5898 讀群組：後台帶了受邀者自己的張數就原樣轉給畫面", async () => {
  const r = await read({ messages: [], last_seq: 3, key: "~u:x", my_cards: { ask: 9, exec: 3 } });
  assertEquals([r.status, r.body.my_cards], [200, { ask: 9, exec: 3 }]);
});

Deno.test("#5898 讀群組：沒有張數時回應裡沒有 my_cards", async () => {
  for (const my_cards of [undefined, null, 5, "x", [1, 2]]) {
    const r = await read({ messages: [], last_seq: 3, key: "~u:x", my_cards });
    assertEquals("my_cards" in r.body, false, String(my_cards));
  }
});
