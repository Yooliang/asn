import { assertEquals } from "jsr:@std/assert@1";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";

const AI = "p_" + "a1".repeat(10);
const ACTIONS: [string, string, Record<string, unknown>][] = [
  ["room_confirm_request", "asn_relay_group_confirm_request", { as_agent: "網站夥伴", kind: "deploy" }],
  ["room_card_request", "asn_relay_room_card_request", { partner_id: AI, seq: 7 }],
];
const BAD = [
  "改標題\n下一行", "改\r標題", "改\t標題", "改\u0000標題", "改\u007f標題", "改\u0085標題", "改\u2028標題", "改\u2029標題",
  "", "   ", "\n", "x".repeat(501), "😀".repeat(501), 5, null, undefined,
];

const send = async (action: string, base: Record<string, unknown>, summary: unknown) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: RoomDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: { id: "x", short: "x", seq: 8, status: "pending" }, error: null }); },
    ring: () => Promise.resolve(), rosterHas: () => Promise.resolve(true),
  };
  const r = await handleNodeRoomAction(deps, { id: "W" }, action, { room: "g1", ...base, summary });
  return { r, calls };
};

for (const [action, fn, base] of ACTIONS) {
  Deno.test(`#6871 ${action}：摘要不是一行、空白或太長都退回，不打資料庫`, async () => {
    for (const s of BAD) {
      const { r, calls } = await send(action, base, s);
      assertEquals([r.status, r.body.error, calls.length], [400, "bad_request", 0], JSON.stringify(s));
    }
  });

  Deno.test(`#6871 ${action}：頭尾空白與換行先去掉，交給資料庫的是去掉後的字；長度照字數算`, async () => {
    for (const [s, want] of [["  改標題\n", "改標題"], ["\u2028改標題\u2029", "改標題"], ["😀".repeat(500), "😀".repeat(500)], ["改 標題", "改 標題"]]) {
      const { r, calls } = await send(action, base, s);
      assertEquals([r.status, calls.map((c) => [c.fn, c.args.p_summary])], [200, [[fn, want]]], JSON.stringify(s));
    }
  });
}
