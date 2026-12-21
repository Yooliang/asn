import { assertEquals } from "jsr:@std/assert@1";
import { askWithoutPermCap, handleNodeRoomAction, type RoomDeps, type RoomMember, statusOfError } from "./rooms.ts";

const MEMBERS: RoomMember[] = [
  { key: "~u:b", name: "案主", label: "案主", kind: "human" },
  { key: "w02~佩佩", name: "工作佩佩", label: "工作佩佩", kind: "window", online: true },
];

function deps(read: Record<string, unknown>, post?: Record<string, unknown>): RoomDeps {
  const handlers: Record<string, () => unknown> = {
    asn_relay_room_read: () => read,
    asn_relay_room_members: () => ({ key: "w02~佩佩", members: MEMBERS }),
    asn_relay_room_wake_set: () => ({ set: true }),
    asn_relay_room_post: () => post ?? {},
  };
  return {
    rpc: (fn) => Promise.resolve({ data: handlers[fn] ? handlers[fn]() : {}, error: null }),
    ring: () => Promise.resolve(),
    rosterHas: () => Promise.resolve(true),
  };
}
const msg = (perm?: string) => ({ seq: 3, from: "~u:b", trust: "member", body: "佩佩幫我看報價", mentions: ["w02~佩佩"], from_kind: "human", ...(perm ? { from_perm: perm } : {}) });
const readOne = async (read: Record<string, unknown>) => {
  const r = await handleNodeRoomAction(deps({ key: "w02~佩佩", last_seq: 3, ...read }), { id: "w02" }, "room_read", { room: "r1", since: "0" });
  assertEquals(r.status, 200);
  return r.body.messages[0];
};

Deno.test("#4399 能問的訊息：這台沒回報 room_perm 就不叫醒，只累積未讀", async () => {
  const m = await readOne({ messages: [msg("ask")], room_perm: false });
  assertEquals([m.for_me, m.wake, m.from_perm], [false, undefined, "ask"]);
});

Deno.test("#4399 能問的訊息：沒回報 room_perm 的讀者不打分、不存叫醒順序", async () => {
  const calls: string[] = [];
  const d = deps({ key: "w02~佩佩", last_seq: 3, messages: [msg("ask")], room_perm: false });
  const rpc = d.rpc;
  d.rpc = (fn, args) => { calls.push(fn); return rpc(fn, args); };
  let scored = 0;
  d.rank = { cfg: { min: 0.5, exemptMentioned: false }, score: () => { scored++; return Promise.resolve(null); } } as unknown as RoomDeps["rank"];
  const r = await handleNodeRoomAction(d, { id: "w02" }, "room_read", { room: "r1", since: "0" });
  assertEquals(r.body.messages[0].for_me, false);
  assertEquals(calls.includes("asn_relay_room_wake_set"), false);
  assertEquals(scored, 0);
});

Deno.test("#4399 能問的訊息：回報了 room_perm 照常叫醒", async () => {
  const m = await readOne({ messages: [msg("ask")], room_perm: true });
  assertEquals([m.for_me, m.wake?.rank], [true, 1]);
});

Deno.test("#4399 不是能問的訊息、或後台還沒有能力欄：照舊叫醒", async () => {
  for (const [perm, cap] of [["do", false], [undefined, false], ["ask", undefined]] as const) {
    const m = await readOne({ messages: [msg(perm)], ...(cap === undefined ? {} : { room_perm: cap }) });
    assertEquals(m.for_me, true, `${perm} ${cap}`);
  }
});

Deno.test("#4399 只看的人發言被後台擋：回 403 與 view_only", async () => {
  assertEquals(statusOfError("view_only"), 403);
  const r = await handleNodeRoomAction(deps({}, { error: "view_only" }), { id: "w02" }, "room_post", { room: "r1", body: "我想說話" });
  assertEquals([r.status, r.body.error], [403, "view_only"]);
});

Deno.test("#4399 askWithoutPermCap 只動能問的那則，不改原物件", () => {
  const ask: { from_perm: string; for_me: boolean; wake?: { rank: number; total: number; before: string[] } } = { from_perm: "ask", for_me: true, wake: { rank: 1, total: 1, before: [] } };
  assertEquals(askWithoutPermCap(ask), { from_perm: "ask", for_me: false });
  assertEquals(ask.for_me, true);
  const other = { from_perm: "view", for_me: true };
  assertEquals(askWithoutPermCap(other), other);
});
