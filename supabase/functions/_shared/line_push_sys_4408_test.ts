import { assert, assertEquals } from "jsr:@std/assert@1";
import { linePushAfterPost, linePushDeps } from "./line_push.ts";
import { GROUP_ACTIONS, type GroupDeps, handleGroupAction } from "./groups.ts";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";
import { handleSystemAlert } from "./system_alert.ts";

const ROOM = "r0123456789abcdef";
const NEW_ROOM = "rnew0123456789ab";
const ID = "0f0f0f0f-1111-4222-8333-444444444444";
const AI = "p_0123456789abcdef0123";
const KEY = "wrk9b2~p01";

const BODIES: Record<string, Record<string, unknown>> = {
  group_invite_accept: { code: "c".repeat(24) },
  group_upgrade: { node: "phn7a1", extra: [KEY] },
  group_leave: { room: ROOM },
  group_ai_add: { room: ROOM, keys: [KEY] },
  group_ai_remove: { room: ROOM, key: KEY },
  group_rename: { room: ROOM, name: "新名字" },
  group_member_remove: { room: ROOM, member: `x:${ID}` },
  group_confirm_decide: { room: ROOM, id: ID, approve: true },
  group_card_grant: { room: ROOM, member: `~u:${ID}`, ai: AI, kind: "ask", count: 1 },
  group_card_submit: { room: ROOM, id: ID, submit: false },
};
const REPLY: Record<string, Record<string, unknown>> = {
  asn_relay_group_invite_accept: { room_id: NEW_ROOM, kind: "room", bell_topics: ["b"] },
  asn_relay_group_upgrade: { id: NEW_ROOM, bell_topics: ["b"] },
  asn_relay_group_confirm_decide: { id: ID, status: "approved", seq: 12, bell_topics: ["b"] },
  asn_relay_group_card_submit: { id: ID, status: "cancelled", seq: 13, bell_topics: ["b"] },
};
const EXPECT: Record<string, [string, number | null]> = {
  group_invite_accept: [NEW_ROOM, null],
  group_upgrade: [NEW_ROOM, null],
  group_confirm_decide: [ROOM, 12],
  group_card_submit: [ROOM, 13],
};

function groupDeps(fail = false, reply: Record<string, unknown> | null = null) {
  const pushed: [string, number | null][] = [];
  const deps: GroupDeps = {
    rpc: async (fn) => fail ? { data: { error: "not_member" }, error: null } : { data: reply ?? REPLY[fn] ?? { ok: true, bell_topics: ["b"] }, error: null },
    ring: async () => {},
    signedUser: async () => ID,
    sha256Hex: async () => "h",
    newCode: () => "c".repeat(24),
    afterPost: (room, seq) => void pushed.push([room, seq]),
  };
  return { deps, pushed };
}

Deno.test("#4408 會寫系統訊息的群組動作成功後都交給同一支推播；失敗不推", async () => {
  for (const [action, body] of Object.entries(BODIES)) {
    const ok = groupDeps();
    assertEquals((await handleGroupAction(ok.deps, { id: "phn7a1" }, action, body)).status, 200, action);
    assertEquals(ok.pushed, [EXPECT[action] ?? [ROOM, null]], action);
    const bad = groupDeps(true);
    assert((await handleGroupAction(bad.deps, { id: "phn7a1" }, action, body)).status >= 400, action);
    assertEquals(bad.pushed, [], action);
  }
});

Deno.test("#4408 不寫群組訊息的群組動作不推；接受邀請時本來就在群組裡也不推", async () => {
  const quiet = [...GROUP_ACTIONS].filter((a) => !(a in BODIES));
  assert(quiet.includes("group_create") && quiet.includes("group_confirm_list") && quiet.includes("group_invite_preview"));
  for (const action of quiet) {
    const w = groupDeps();
    await handleGroupAction(w.deps, { id: "phn7a1" }, action, { room: ROOM, code: "c".repeat(24), name: "群組", kind: "room", id: ID, key: KEY, member: `x:${ID}`, ai_note: null });
    assertEquals(w.pushed, [], action);
  }
  const again = groupDeps(false, { joined: true, room_id: NEW_ROOM, kind: "room" });
  assertEquals((await handleGroupAction(again.deps, { id: "phn7a1" }, "group_invite_accept", BODIES.group_invite_accept)).status, 200);
  assertEquals(again.pushed, []);
});

Deno.test("#4408 AI 發起主持人確認、要執行卡寫進群組後也推；不用卡的不推", async () => {
  const pushed: [string, number | null][] = [];
  const mk = (reply: Record<string, unknown>): RoomDeps => ({
    rpc: async () => ({ data: reply, error: null }),
    ring: async () => {},
    rosterHas: async () => true,
    afterPost: (room, seq) => void pushed.push([room, seq]),
  });
  const conf = await handleNodeRoomAction(mk({ id: ID, short: "abc", seq: 21, status: "pending", bell_topics: ["b"] }), { id: "wrk9b2" }, "room_confirm_request", {
    room: ROOM, as_agent: "p01", kind: "install_software", summary: "裝東西",
  });
  assertEquals(conf.status, 200);
  const card = await handleNodeRoomAction(mk({ id: ID, short: "abc", status: "pending", seq: 22, exec: 1, bell_topics: ["b"] }), { id: "wrk9b2" }, "room_card_request", {
    room: ROOM, partner_id: AI, seq: 3, summary: "請幫我跑",
  });
  assertEquals(card.status, 200);
  const free = await handleNodeRoomAction(mk({ free: true }), { id: "wrk9b2" }, "room_card_request", { room: ROOM, partner_id: AI, seq: 3, summary: "請幫我跑" });
  assertEquals(free.body, { free: true });
  assertEquals(pushed, [[ROOM, 21], [ROOM, 22]]);
});

Deno.test("#4408 系統告警寫進群組後也推；資料庫擋下不推", async () => {
  const pushed: [string, number | null][] = [];
  const deps = (data: Record<string, unknown>) => ({ rpc: async () => ({ data, error: null }), ring: async () => {}, afterPost: (room: string, seq: number | null) => void pushed.push([room, seq]) });
  assertEquals((await handleSystemAlert(deps({ seq: 31, bell_topics: ["b"] }), "wrk9b2", { room: ROOM, code: "disk_full" })).status, 200);
  assertEquals((await handleSystemAlert(deps({ error: "rate_limited" }), "wrk9b2", { room: ROOM, code: "disk_full" })).status, 429);
  assertEquals(pushed, [[ROOM, 31]]);
});

Deno.test("#4408 系統訊息沒有序號時照樣問資料庫，由資料庫取群組最新一則", async () => {
  const calls: Record<string, unknown>[] = [];
  const env: Record<string, string> = { ASN_LIFF_ID: "1234567890-AbCdEfGh", ASN_LIFF_ORIGINS: "https://asn-liff.web.app", ASN_LINE_LOGIN_CHANNEL_ID: "1234567890", ASN_LINE_PUSH_TOKEN: "t" };
  const deps = linePushDeps((k) => env[k], async (_fn, args) => (calls.push(args), { data: { targets: [] }, error: null }))!;
  deps.wait = () => Promise.resolve();
  assertEquals(await linePushAfterPost(deps, ROOM, null), 0);
  assertEquals(await linePushAfterPost(deps, ROOM, 0), 0);
  assertEquals(calls, [{ p_room: ROOM, p_seq: null, p_day_max: 5 }]);
});

Deno.test("#4408 接線：relay 把同一支 afterPost 交給群組發言、群組動作與系統告警", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(src.includes("const afterPost = LINE_PUSH ? (room: string, seq: number | null) => signal.background(linePushAfterPost(LINE_PUSH, room, seq)) : undefined;"));
  assert(/const roomDeps = \(\): RoomDeps => \(\{\n  afterPost,/.test(src));
  assert(src.includes("handleSystemAlert({ rpc: async (fn, args) => await db.rpc(fn, args), ring, afterPost }"));
  assert(/handleGroupAction\(\{[^}]*liffInviteBase: LIFF_INVITE_BASE, afterPost,\n/.test(src));
});
