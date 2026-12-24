import { assert, assertEquals } from "jsr:@std/assert@1";
import * as rooms from "./rooms.ts";
import { handleNodeRoomAction, type RoomDeps, type RoomMember, statusOfError, wakeInfoOf, wakeOrder, wokenAis, wokenOffline } from "./rooms.ts";
import { CAPS_KEYS } from "./asn_presence.ts";

const HUMAN = { key: "~u:b", name: "案主", label: "案主", kind: "human" };
const OLD = { key: "w01~阿舊", name: "阿舊", label: "阿舊", kind: "window", online: true, room_perm: false };
const NEW = { key: "w02~佩佩", name: "佩佩", label: "佩佩", kind: "window", online: true, room_perm: false };
const MEMBERS: RoomMember[] = [HUMAN, OLD, NEW];
const ask = (mentions: string[], extra: Record<string, unknown> = {}) => ({ from: "~u:b", trust: "member", mentions, from_kind: "human", from_perm: "ask", ...extra });

function deps(read: Record<string, unknown>, post?: Record<string, unknown>): RoomDeps {
  const handlers: Record<string, () => unknown> = {
    asn_relay_room_read: () => read,
    asn_relay_room_members: () => ({ key: NEW.key, members: MEMBERS }),
    asn_relay_room_wake_set: () => ({ set: true }),
    asn_relay_room_post: () => post ?? {},
  };
  return {
    rpc: (fn) => Promise.resolve({ data: handlers[fn] ? handlers[fn]() : {}, error: null }),
    ring: () => Promise.resolve(),
    rosterHas: () => Promise.resolve(true),
  };
}
const readOne = async (msg: Record<string, unknown>) => {
  const r = await handleNodeRoomAction(deps({ key: NEW.key, last_seq: 3, room_perm: false, messages: [{ seq: 3, body: "佩佩幫我看報價", ...msg }] }), { id: "w02" }, "room_read", { room: "r1", since: "0" });
  assertEquals(r.status, 200);
  return r.body.messages[0];
};

Deno.test("#6852 帶舊 from_perm ask、這台沒回報能力：被點名的 AI 照樣叫醒、排順位", async () => {
  const m = await readOne(ask([NEW.key]));
  assertEquals([m.for_me, m.wake?.rank, m.wake?.total], [true, 1, 1]);
});

Deno.test("#6852 帶舊 from_perm ask：讀者會打分、存叫醒順序", async () => {
  const calls: string[] = [];
  const d = deps({ key: NEW.key, last_seq: 3, room_perm: false, messages: [{ seq: 3, body: "兩位看一下", ...ask([OLD.key, NEW.key]) }] });
  const rpc = d.rpc;
  d.rpc = (fn, args) => { calls.push(fn); return rpc(fn, args); };
  let scored = 0;
  d.rank = { cfg: { min: 0.5, exemptMentioned: false }, score: () => { scored++; return Promise.resolve(null); } } as unknown as RoomDeps["rank"];
  const r = await handleNodeRoomAction(d, { id: "w02" }, "room_read", { room: "r1", since: "0" });
  assertEquals(r.body.messages[0].for_me, true);
  assertEquals(calls.includes("asn_relay_room_wake_set"), true);
  assertEquals(scored, 1);
});

Deno.test("#6852 沒回報能力的 AI 照樣排進叫醒順序與離線列", () => {
  const msg = ask([OLD.key, NEW.key]);
  assertEquals(wokenAis(msg, MEMBERS, NEW.key)?.map((m) => m.key).sort(), [OLD.key, NEW.key].sort());
  assertEquals(wakeOrder(msg, MEMBERS, NEW.key)?.total, 2);
  assertEquals(wakeInfoOf(msg, MEMBERS, NEW.key)?.map((e) => e.key).sort(), [OLD.key, NEW.key].sort());
  assertEquals(wakeOrder(msg, MEMBERS, OLD.key)?.total, 2);
  const off: RoomMember[] = [HUMAN, { ...OLD, online: false }, NEW];
  assertEquals(wokenOffline(msg, off, NEW.key).map((m) => m.key), [OLD.key]);
  assertEquals(wokenAis(ask([OLD.key]), off, NEW.key)?.map((m) => m.key), [NEW.key]);
});

Deno.test("#6852 沒點名、點了別人：照樣不叫醒", async () => {
  assertEquals((await readOne(ask([]))).for_me, false);
  assertEquals((await readOne(ask([OLD.key]))).for_me, false);
});

Deno.test("#6852 卡用完（wake_ok false）照樣不叫醒", async () => {
  const m = await readOne(ask([NEW.key], { wake_ok: false }));
  assertEquals([m.for_me, m.wake], [false, undefined]);
  assertEquals((await readOne({ ...ask([NEW.key], { wake_ok: false }), from_perm: undefined })).for_me, false);
});

Deno.test("#6852 能問的判斷整個拿掉：沒有 askWithoutPermCap，能力鍵沒有 room_perm", () => {
  assert(!("askWithoutPermCap" in rooms));
  assert(!(CAPS_KEYS as readonly string[]).includes("room_perm"));
});

Deno.test("只看的人發言被後台擋：回 403 與 view_only", async () => {
  assertEquals(statusOfError("view_only"), 403);
  const r = await handleNodeRoomAction(deps({}, { error: "view_only" }), { id: "w02" }, "room_post", { room: "r1", body: "我想說話" });
  assertEquals([r.status, r.body.error], [403, "view_only"]);
});
