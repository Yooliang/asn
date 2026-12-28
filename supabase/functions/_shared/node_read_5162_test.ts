import { assertEquals } from "jsr:@std/assert@1";
import { handleNodeRead, isNodeRead, splitViews } from "./node_read.ts";

// deno-lint-ignore no-explicit-any
type Json = any;
const ROOM = "dm-0123456789abcdef0123";

const run = (answers: Record<string, Json>, params: Json = { room: ROOM, since: 0 }) =>
  handleNodeRead({
    rpc: (fn: string) => Promise.resolve(answers[fn]?.failed ? { data: null, error: { message: "x" } } : { data: answers[fn] ?? null, error: null }),
  } as Json, { id: "n1" }, null, params);
const page = { kind: "pair", room: ROOM, last_seq: 1, full: false, views: [{ id: "p:a", messages: [{ seq: 1, body: "甲", for_me: true }] }] };

Deno.test("#5162 照節點讀：附件查不到時整次失敗，不當成沒有附件", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    assertEquals(await run({ asn_relay_node_read: page, asn_relay_attach_for: { failed: true } }), { status: 500, body: { error: "internal" } });
    assertEquals(await run({ asn_relay_node_read: { failed: true } }), { status: 500, body: { error: "internal" } });
  } finally { console.error = quiet; }
});

Deno.test("#5162 照節點讀：附件跟著共用的內文只回一份；開關關著交回原本的讀法", async () => {
  const file = { id: "f1", name: "圖.png", room_seq: 1 };
  const r = await run({ asn_relay_node_read: page, asn_relay_attach_for: [file] });
  assertEquals(r!.status, 200);
  assertEquals(r!.body.messages[0].attachments.map((a: Json) => a.id), ["f1"]);
  assertEquals(r!.body.views[0].messages, [{ seq: 1 }]);
  assertEquals(await run({ asn_relay_node_read: { error: "dm_rooms_off" } }), null);
});

Deno.test("#5162 照節點讀：群組裡這台的每一位都讀不到時回 not_member；還有一位讀得到就照回，讀不到的列在 skipped", async () => {
  const room = "g-0123456789abcdef0123", bad = { id: "p:b", agent: "x".repeat(300), messages: [] }, good = { id: "p:a", agent: "p01", messages: [] };
  const read = (views: Json[]) => run({ asn_relay_node_read: { ...page, kind: "group", room, views }, asn_relay_attach_for: [] }, { room, since: 0 });
  assertEquals(await read([bad]), { status: 403, body: { error: "not_member" } });
  const some = await read([bad, good]);
  assertEquals([some!.status, some!.body.views.map((v: Json) => v.id), some!.body.skipped], [200, ["p:a"], [{ id: "p:b", error: "bad_agent" }]]);
});

Deno.test("#5162 照節點讀：只有 room_read 帶 by_node、對話編號合格才走這裡", () => {
  assertEquals(isNodeRead("room_read", { room: ROOM, by_node: true }), true);
  assertEquals(isNodeRead("room_read", { room: ROOM, by_node: "1" }), true);
  for (const [action, params] of [["room_read", { room: ROOM }], ["room_read", { room: ROOM, by_node: false }], ["room_read", { room: "a b", by_node: true }], ["room_list", { room: ROOM, by_node: true }]] as const) {
    assertEquals(isNodeRead(action, params), false, JSON.stringify([action, params]));
  }
});

Deno.test("#5162 照節點讀：每位不一樣的欄位、只有一位有的欄位，都留在他自己的格子", () => {
  const out = splitViews([
    { id: "p:a", messages: [{ seq: 2, body: "乙", for_me: true, wake: { rank: 1 } }] },
    { id: "p:b", messages: [{ seq: 1, body: "甲", for_me: false }, { seq: 2, body: "乙", for_me: false }] },
  ]);
  assertEquals(out.messages, [{ seq: 1, body: "甲", for_me: false }, { seq: 2, body: "乙" }]);
  assertEquals(out.views.map((v) => v.messages), [[{ seq: 2, for_me: true, wake: { rank: 1 } }], [{ seq: 1 }, { seq: 2, for_me: false }]]);
});
