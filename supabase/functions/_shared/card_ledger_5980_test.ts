import { assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT } from "./card_quota.ts";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";

const PID = "p_" + "1".repeat(20);
const use = (data: unknown) =>
  handleNodeRoomAction({
    rpc: () => Promise.resolve({ data, error: null }),
    ring: () => Promise.resolve(),
    rosterHas: () => Promise.resolve(true),
  } as RoomDeps, { id: "H" }, "room_card_use", { room: "g1", partner_id: PID, seq: 7, kind: "exec" });

Deno.test("#5980 改執行：後台退回詢問卡時，回應帶 refunded；沒退就不帶", async () => {
  assertEquals((await use({ remaining: 2, refunded: true })).body, { remaining: 2, refunded: true });
  assertEquals((await use({ remaining: 2 })).body, { remaining: 2 });
  assertEquals((await use({ remaining: 2, refunded: "yes" })).body, { remaining: 2 });
});

Deno.test("#5980 發言當下扣卡用的系統預設（資料庫裡）跟 card_quota.ts 的 10／3 一樣", async () => {
  const sql = await Deno.readTextFile(new URL("../../migrations/20261224480000_card_ledger.sql", import.meta.url));
  const m = sql.match(/select case p_kind when 'ask' then (\d+) when 'exec' then (\d+) end;/);
  assertEquals(m && [Number(m[1]), Number(m[2])], [ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT]);
});
