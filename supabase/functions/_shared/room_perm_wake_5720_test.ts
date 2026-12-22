import { assertEquals } from "jsr:@std/assert@1";
import { type RoomMember, wakeInfoOf, wakeOrder, wokenAis, wokenOffline } from "./rooms.ts";

const HUMAN: RoomMember = { key: "~u:b", name: "案主", label: "案主", kind: "human" };
const OLD: RoomMember = { key: "w01~阿舊", name: "阿舊", label: "阿舊", kind: "window", online: true, room_perm: false };
const NEW: RoomMember = { key: "w02~佩佩", name: "佩佩", label: "佩佩", kind: "window", online: true, room_perm: true };
const ask = (mentions: string[]) => ({ from: "~u:b", trust: "member", mentions, from_kind: "human", from_perm: "ask" });

Deno.test("#5720 能問的訊息混群：沒回報 room_perm 的舊版橋 AI 不占順位，新版排第一", () => {
  const members = [HUMAN, OLD, NEW];
  const msg = ask([OLD.key, NEW.key]);
  assertEquals(wokenAis(msg, members, NEW.key)?.map((m) => m.key), [NEW.key]);
  assertEquals(wakeOrder(msg, members, NEW.key), { rank: 1, total: 1, before: [] });
  assertEquals(wakeInfoOf(msg, members, NEW.key)?.map((e) => e.key), [NEW.key]);
});

Deno.test("#5720 能問的訊息混群：舊版橋分數過門檻、新版沒過時，保底給新版不給舊版", () => {
  const members = [HUMAN, OLD, NEW];
  const msg = ask([OLD.key, NEW.key]);
  const rank = { scores: { "阿舊": 0.9, "佩佩": 0.1 }, min: 0.5 };
  const wake = wakeOrder(msg, members, NEW.key, rank);
  assertEquals([wake?.rank, wake?.total, wake?.hold, wake?.fb], [1, 1, undefined, true]);
  assertEquals(wakeInfoOf(msg, members, NEW.key, rank)?.map((e) => [e.key, e.rank, e.hold]), [[NEW.key, 1, false]]);
});

Deno.test("#5720 能問的訊息：離線的舊版橋 AI 不列進叫醒結果的離線列", () => {
  const members = [HUMAN, { ...OLD, online: false }, NEW];
  const msg = ask([OLD.key, NEW.key]);
  assertEquals(wokenOffline(msg, members, NEW.key), []);
  assertEquals(wakeInfoOf(msg, members, NEW.key)?.map((e) => e.key), [NEW.key]);
});

Deno.test("#5720 能問的訊息點名離線舊版橋：退回叫醒只叫在線的新版橋", () => {
  const otherOld: RoomMember = { key: "w03~阿老", name: "阿老", label: "阿老", kind: "window", online: true, room_perm: false };
  const members = [HUMAN, { ...OLD, online: false }, otherOld, NEW];
  assertEquals(wokenAis(ask([OLD.key]), members, NEW.key)?.map((m) => m.key), [NEW.key]);
});

Deno.test("#5720 不是能問的訊息、或成員還沒有 room_perm 欄（舊後台）：照舊排入", () => {
  const members = [HUMAN, OLD, NEW];
  for (const perm of ["do", "view", undefined]) {
    const msg = { ...ask([OLD.key, NEW.key]), from_perm: perm };
    assertEquals(wokenAis(msg, members, NEW.key)?.map((m) => m.key).sort(), [OLD.key, NEW.key].sort(), String(perm));
  }
  const legacy = [HUMAN, { ...OLD, room_perm: undefined }, NEW];
  assertEquals(wokenAis(ask([OLD.key, NEW.key]), legacy, NEW.key)?.length, 2);
});

Deno.test("#5720 能問的訊息：離線的新版橋 AI 列進叫醒結果的離線列（hold、rank 0）", () => {
  const members = [HUMAN, { ...NEW, key: "w04~離線新版", name: "離線新版", label: "離線新版", online: false }, NEW];
  const msg = ask(["w04~離線新版", NEW.key]);
  assertEquals(wokenOffline(msg, members, NEW.key).map((m) => m.key), ["w04~離線新版"]);
  assertEquals(wakeInfoOf(msg, members, NEW.key)?.map((e) => [e.key, e.rank, e.hold]), [[NEW.key, 1, false], ["w04~離線新版", 0, true]]);
});
