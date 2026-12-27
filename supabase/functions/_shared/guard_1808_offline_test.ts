import { assertEquals } from "jsr:@std/assert@1";
import { type RoomMember, wakeOrder, wokenAis } from "./rooms.ts";

const MEMBERS: RoomMember[] = [
  { key: "~owner", name: "本人", kind: "owner" },
  { key: "w02~佩佩", name: "工作佩佩", label: "工作佩佩", kind: "window", online: true },
  { key: "n40~珊宜", name: "40珊宜", label: "40珊宜", kind: "window", online: false },
  { key: "aegis", name: "牧陽 Aegis", label: "牧陽 Aegis", kind: "claude", online: true },
];
const BOTH = { from: "~owner", trust: "owner", mentions: ["w02~佩佩", "n40~珊宜"] };

Deno.test("#1659 守門：離線的 AI 不佔回覆順位，在線的工作佩佩是第一順位、不延遲", () => {
  const w = wakeOrder(BOTH, MEMBERS, "w02~佩佩")!;
  assertEquals([w.rank, w.total, w.before], [1, 1, []]);
  // 對照：兩位都在線時 40珊宜 排前面，工作佩佩要等
  const allOn = MEMBERS.map((m) => ({ ...m, online: true }));
  assertEquals(wakeOrder(BOTH, allOn, "w02~佩佩")!.rank, 2);
});

Deno.test("#8197 守門：點名的人離線不改叫別人，點名裡有在線的才叫那一位", () => {
  const picked = { from: "~owner", trust: "owner", mentions: ["n40~珊宜", "w02~佩佩"] };
  assertEquals(wokenAis(picked, MEMBERS, "w02~佩佩")!.map((m) => m.key), ["w02~佩佩"]);
  assertEquals(wokenAis(picked, MEMBERS, "aegis"), null);
  for (const self of ["w02~佩佩", "aegis"]) assertEquals(wokenAis({ ...picked, mentions: ["n40~珊宜"] }, MEMBERS, self), null);
});

Deno.test("#1656 守門：沒有 online 欄位（舊後台）一律當在線，行為不變", () => {
  const old = MEMBERS.map(({ online: _o, ...m }) => m as RoomMember);
  assertEquals(wakeOrder(BOTH, old, "w02~佩佩"), { rank: 2, total: 2, before: ["40珊宜"] });
});
