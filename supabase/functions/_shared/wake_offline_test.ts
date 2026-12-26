import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleNodeRoomAction, type RoomDeps, type RoomMember, silentCandidates, wakeInfoOf, wakeOrder, wokenAis, wokenOffline } from "./rooms.ts";

const AIS: RoomMember[] = [
  { key: "~owner", name: "擁有者", kind: "owner" },
  { key: "w02~佩佩", name: "工作佩佩", label: "工作佩佩", kind: "window", online: true },
  { key: "n40~珊宜", name: "40珊宜", label: "40珊宜", kind: "window", online: false },
  { key: "aegis", name: "牧陽 Aegis", label: "牧陽 Aegis", kind: "claude", online: true },
  { key: "~u:abc", name: "阿明", label: "阿明", kind: "human" },
];
const ALL_ON: RoomMember[] = AIS.map((m) => (m.online === false ? { ...m, online: true } : m));
const MSG = { from: "~owner", trust: "owner", mentions: [] as string[] };
const MENTION_BOTH = { from: "~owner", trust: "owner", mentions: ["w02~佩佩", "n40~珊宜"] };

Deno.test("離線的不排順位：點名工作佩佩和（已關機的）40珊宜，工作佩佩是第一順位、不延遲", () => {
  // 對照：兩位都在線時，40珊宜（字串排序在前）排第一，工作佩佩要等
  assertEquals(wakeOrder(MENTION_BOTH, ALL_ON, "w02~佩佩"), { rank: 2, total: 2, before: ["40珊宜"] });
  const w = wakeOrder(MENTION_BOTH, AIS, "w02~佩佩")!;
  assertEquals([w.rank, w.total, w.before], [1, 1, []]);
});

Deno.test("沒有點名（全員）：離線的不算在 total、不在 before；在線的照原本規則排", () => {
  const a = wakeOrder(MSG, AIS, "aegis")!, p = wakeOrder(MSG, AIS, "w02~佩佩")!;
  assertEquals([p.rank, p.total, p.before], [1, 2, []]);
  assertEquals([a.rank, a.total, a.before], [2, 2, ["工作佩佩"]]);
});

Deno.test("被點到的人全部離線：讀者自己仍是第一順位（集合不會變空、不出錯、不被略過）", () => {
  const msg = { from: "~owner", trust: "owner", mentions: ["w02~佩佩", "aegis", "n40~珊宜"] };
  const allOff = AIS.map((m) => (m.key === "~owner" || m.key === "~u:abc" ? m : { ...m, online: false }));
  for (const self of ["w02~佩佩", "aegis", "n40~珊宜"]) {
    const w = wakeOrder(msg, allOff, self)!;
    assertEquals([w.rank, w.total, w.before], [1, 1, []], self);
    assert(!w.hold);
    assertEquals(wokenAis(msg, allOff, self)!.map((m) => m.key), [self]);
  }
  assertEquals(wakeOrder({ from: "~owner", trust: "owner", mentions: ["aegis"] }, allOff, "w02~佩佩"), null);
});

Deno.test("沒有 online 欄位（舊後台）或真人：一律當在線，行為和以前一樣", () => {
  const old = AIS.map(({ online: _o, ...m }) => m as RoomMember);
  assertEquals(wakeOrder(MENTION_BOTH, old, "w02~佩佩"), { rank: 2, total: 2, before: ["40珊宜"] });
  assertEquals(wokenOffline(MENTION_BOTH, old, "w02~佩佩"), []);
  assertEquals(wokenAis(MSG, AIS, "w02~佩佩")!.some((m) => m.kind === "human"), false);
});

Deno.test("wake_info：離線的 AI 列在最後、標略過（rank 0、hold），不佔順位；沒有分數也沒有多餘欄位", () => {
  const info = wakeInfoOf(MENTION_BOTH, AIS, "w02~佩佩")!;
  assertEquals(info, [{ key: "w02~佩佩", rank: 1, hold: false }, { key: "n40~珊宜", rank: 0, hold: true }]);
  const all = wakeInfoOf(MSG, AIS, "w02~佩佩")!;
  assertEquals(all.map((e) => [e.key, e.rank, e.hold]), [["w02~佩佩", 1, false], ["aegis", 2, false], ["n40~珊宜", 0, true]]);
  // 全員在線時和以前完全一樣
  assertEquals(wakeInfoOf(MSG, ALL_ON, "w02~佩佩")!.map((e) => [e.key, e.rank, e.hold]), [["n40~珊宜", 1, false], ["w02~佩佩", 2, false], ["aegis", 3, false]]);
});

Deno.test("離線的人上線後讀到同一則：集合裡他自己一定在，若他是唯一被點名的就是第一順位（上線後照樣會回）", () => {
  const only = { from: "~owner", trust: "owner", mentions: ["n40~珊宜"] };
  assertEquals(wokenOffline(only, AIS, "w02~佩佩").map((m) => m.key), ["n40~珊宜"], "離線的被點名者只在叫醒結果裡標出來");
  const w = wakeOrder(only, AIS, "n40~珊宜")!;
  assertEquals([w.rank, w.total], [1, 1]);
});

Deno.test("AI 發的、沒點名的訊息：候選只含在線的 AI（離線的不送去打分、不佔名額）", () => {
  const c = silentCandidates({ from: "aegis" }, AIS);
  assertEquals(c.map((m) => m.key), ["w02~佩佩"]);
});

Deno.test("room_read：離線的 40珊宜 不再讓工作佩佩延遲；存下的 wake_info 把離線的標略過", async () => {
  const messages = [{ seq: 5, from: "~owner", trust: "owner", body: "佩佩幫我看", mentions: ["w02~佩佩", "n40~珊宜"] }];
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const handlers: Record<string, () => unknown> = {
    asn_relay_room_read: () => ({ key: "w02~佩佩", last_seq: 5, messages }),
    asn_relay_room_members: () => ({ key: "w02~佩佩", members: AIS }),
    asn_relay_room_wake_set: () => ({ set: true }),
  };
  const deps: RoomDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); const h = handlers[fn]; return Promise.resolve({ data: h ? h() : {}, error: null }); },
    ring: () => Promise.resolve(),
    rosterHas: () => Promise.resolve(true),
  };
  const r = await handleNodeRoomAction(deps, { id: "w02" }, "room_read", { room: "r1", since: "0" });
  assertEquals(r.status, 200);
  const m = r.body.messages[0];
  assertEquals([m.for_me, m.wake.rank, m.wake.total, m.wake.before], [true, 1, 1, []]);
  const set = calls.find((c) => c.fn === "asn_relay_room_wake_set")!;
  assertEquals(set.args.p_info, [{ key: "w02~佩佩", rank: 1, hold: false }, { key: "n40~珊宜", rank: 0, hold: true }]);
});

Deno.test("被點名的離線、後台在點名裡補了在線的工作佩佩：只叫醒工作佩佩，牧陽不叫", () => {
  const msg = { from: "~owner", trust: "owner", mentions: ["n40~珊宜", "w02~佩佩"] };
  const p = wakeOrder(msg, AIS, "w02~佩佩")!;
  assertEquals([p.rank, p.total, p.before], [1, 1, []]);
  assertEquals(wakeOrder(msg, AIS, "aegis"), null);
  const self40 = wakeOrder(msg, AIS, "n40~珊宜")!;
  assertEquals([self40.rank, self40.total], [1, 2], "被點名的人自己讀到＝他在線，照一般規則回");
  assertEquals(wakeInfoOf(msg, AIS, "w02~佩佩")!.map((e) => [e.key, e.rank, e.hold]), [["w02~佩佩", 1, false], ["n40~珊宜", 0, true]]);
});

Deno.test("讀信時不自己補人：點名裡沒有自己就不叫醒，不管被點名的在不在線", () => {
  const f = (m: { from: string; trust: string; mentions: string[]; is_seed?: boolean; from_kind?: string }, self = "w02~佩佩") => wokenAis(m, AIS, self);
  assertEquals(f({ from: "~owner", trust: "owner", mentions: ["n40~珊宜"] }), null);
  assertEquals(f({ from: "~owner", trust: "owner", mentions: ["n40~珊宜", "aegis"] }), null);
  assertEquals(f({ from: "~owner", trust: "owner", mentions: ["n40~珊宜", "~u:abc"] }), null);
  assertEquals(f({ from: "aegis", trust: "member", mentions: ["n40~珊宜"], from_kind: "ai" }), null);
  assertEquals(f({ from: "~owner", trust: "owner", mentions: ["n40~珊宜"], is_seed: true }), null);
  assertEquals(f({ from: "~owner", trust: "owner", mentions: ["n40~珊宜"], from_kind: "system" }), null);
  assertEquals(f({ from: "~owner", trust: "owner", mentions: ["x:zzz"] }), null);
  assertEquals(f({ from: "~owner", trust: "owner", mentions: ["n40~珊宜"] }, "n40~珊宜")!.map((m) => m.key), ["n40~珊宜"]);
});

Deno.test("room_read：後台補上的工作佩佩讀到這則會叫醒、順位 1；點名裡沒有他就不叫醒", async () => {
  const read = async (mentions: string[], extra: Record<string, unknown> = {}) => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const handlers: Record<string, () => unknown> = {
      asn_relay_room_read: () => ({ key: "w02~佩佩", last_seq: 6, messages: [{ seq: 6, from: "~owner", trust: "owner", body: "珊宜看一下", mentions, ...extra }] }),
      asn_relay_room_members: () => ({ key: "w02~佩佩", members: AIS }),
      asn_relay_room_wake_set: () => ({ set: true }),
    };
    const deps: RoomDeps = {
      rpc: (fn, args) => { calls.push({ fn, args }); const h = handlers[fn]; return Promise.resolve({ data: h ? h() : {}, error: null }); },
      ring: () => Promise.resolve(),
      rosterHas: () => Promise.resolve(true),
    };
    const r = await handleNodeRoomAction(deps, { id: "w02" }, "room_read", { room: "r1", since: "0" });
    return { m: r.body.messages[0], set: calls.find((c) => c.fn === "asn_relay_room_wake_set")?.args.p_info as { key: string }[] | undefined };
  };
  const picked = await read(["n40~珊宜", "w02~佩佩"]);
  assertEquals([picked.m.for_me, picked.m.wake.rank, picked.m.wake.total], [true, 1, 1]);
  assertEquals(picked.set!.map((e) => e.key), ["w02~佩佩", "n40~珊宜"]);
  for (const from of [{}, { from: "~u:abc", trust: "member", from_kind: "human" }]) {
    const other = await read(["n40~珊宜"], from);
    assertEquals([other.m.for_me, other.m.wake, other.set], [false, undefined, undefined]);
  }
});
