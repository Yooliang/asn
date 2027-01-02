import { assert, assertEquals } from "jsr:@std/assert@1";
import { CAPS_KEYS, dmRoomsFlag, handleWebPresence } from "./asn_presence.ts";
import { handlePairAction, isPairCall } from "./pairs.ts";
import { notifyPairPush } from "./push_ctl.ts";
import { WEB_ALLOWED_ACTIONS } from "./web_session.ts";

// deno-lint-ignore no-explicit-any
type Json = any;
const ROOM = "dm-0123456789abcdef0123";
const USER = "11111111-1111-1111-1111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222", GONE = "33333333-3333-4333-8333-333333333333";
const CID = "cccccccc-0000-4000-8000-000000000001";
const P = "p_00000000000000000001";

function world(answers: Record<string, Json>, signedUser: string | null = USER) {
  const calls: [string, Json][] = [], rings: [string, Json][] = [];
  let pushed = 0;
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push([fn, args]);
      const a = answers[fn];
      if (a?.failed) return Promise.resolve({ data: null, error: a.failed });
      return Promise.resolve({ data: typeof a === "function" ? a(args) : a ?? null, error: null });
    },
    ring: (t: string, p?: Record<string, unknown>) => { rings.push([t, p]); return Promise.resolve(); },
    wakeBell: { kind: "mail" },
    signedUser,
    push: () => { pushed++; },
  };
  return { calls, rings, pushed: () => pushed, run: (action: string, params: Json) => handlePairAction(deps, { id: "n1" }, action, params) };
}

Deno.test("#3069 只有兩人對話的動作與編號走這裡，群組編號照舊走群組", () => {
  for (const a of ["pair_open", "room_ack", "room_delivered"]) assert(isPairCall(a, {}), a);
  for (const a of ["room_post", "room_read"]) {
    assert(isPairCall(a, { room: ROOM }));
    for (const room of ["g012345678901", "dm-short", "team", undefined]) assertEquals(isPairCall(a, { room }), false, `${a} ${room}`);
  }
  for (const a of ["room_list", "room_pin_get", "room_card_use", "room_confirm_request"]) assertEquals(isPairCall(a, { room: ROOM }), false, a);
  for (const a of ["pair_open", "room_ack", "room_delivered"]) assert(WEB_ALLOWED_ACTIONS.has(a), a);
});

Deno.test("#3069 開對話：對象只能指定一種；身分只取自金鑰與簽章；開關關著回找不到", async () => {
  const w = world({ asn_relay_pair_open: { room: ROOM, key: "u:x" } });
  assertEquals((await w.run("pair_open", { partner_id: P, p_node: "n9", signed_user: "x" })).body, { room: ROOM, key: "u:x" });
  assertEquals(w.calls[0], ["asn_relay_pair_open", { p_node: "n1", p_label: null, p_signed_user: USER, p_peer_person: false, p_peer_partner: P, p_peer_node: null, p_peer_label: null }]);
  for (const bad of [{}, { partner_id: P, person: true }, { partner_id: P, node: "n2" }, { partner_id: "p_x" }, { node: "n 2" }, { node: "n2", agent: "a~b" }, { node: 3 }, { person: true, as_agent: "a~b" }]) {
    assertEquals((await w.run("pair_open", bad)).status, 400, JSON.stringify(bad));
  }
  assertEquals(w.calls.length, 1);
  assertEquals(await world({ asn_relay_pair_open: { error: "dm_rooms_off" } }).run("pair_open", { person: true }), { status: 404, body: { error: "not_found" } });
  assertEquals((await world({ asn_relay_pair_open: { error: "same_identity" } }).run("pair_open", { person: true })).status, 409);
});

Deno.test("#3069 寄出後查不到附件有沒有附上：說沒附上，不當成齊全", async () => {
  const w = world({
    asn_relay_attach_claim: {}, asn_relay_attach_bind: { bound: 1 },
    asn_relay_pair_post: { room: ROOM, seq: 7, id: "L", from: "u:x" }, asn_relay_pair_sent: { failed: { message: "timeout" } },
  });
  const r = await w.run("room_post", { room: ROOM, body: "hi", client_id: CID, attachment_ids: [FILE] });
  assertEquals([r.status, r.body.attachments_missing], [200, [FILE]]);
});

Deno.test("#3069 寄信：叫醒鈴只敲後台給的對方、同步鈴另外敲、附件先綁再敲鈴、對方是人才推播", async () => {
  const w = world({
    asn_relay_attach_claim: {}, asn_relay_attach_bind: { bound: 1 },
    asn_relay_pair_post: { room: ROOM, seq: 7, id: "L", from: "u:x", push: true, bell_topics: ["peer"], sync_topics: ["mine"] },
    asn_relay_pair_sent: { missing: [GONE] },
  });
  const r = await w.run("room_post", { room: ROOM, body: "hi", reply_to: 3, expects_reply: false, client_id: CID, voice: true, attachment_ids: [FILE, GONE] });
  assertEquals(r, { status: 200, body: { room: ROOM, seq: 7, id: "L", mentions: [], attachments_missing: [GONE] } });
  assertEquals(w.calls.map((c) => c[0]), ["asn_relay_attach_claim", "asn_relay_pair_post", "asn_relay_attach_bind", "asn_relay_pair_sent", "asn_relay_sent_quota"]);
  assertEquals(w.calls[1][1], { p_node: "n1", p_label: null, p_signed_user: USER, p_room: ROOM, p_body: "hi", p_reply_to_seq: 3, p_client_id: CID, p_voice: true, p_expects_reply: false });
  assertEquals(w.rings, [["peer", { kind: "mail" }], ["mine", { kind: "sync" }]]);
  assertEquals(w.pushed(), 1);
  const plain = world({ asn_relay_pair_post: { room: ROOM, seq: 8, id: "M", push: false, bell_topics: ["peer"] } }, null);
  await plain.run("room_post", { room: ROOM, body: "hi", as_agent: "p01" });
  assertEquals([plain.calls.map((c) => c[0]), plain.pushed()], [["asn_relay_pair_post", "asn_relay_sent_quota"], 0]);
  assertEquals([plain.calls[0][1].p_label, plain.calls[0][1].p_signed_user, "p_expects_reply" in plain.calls[0][1]], ["p01", null, false]);
});

Deno.test("#3069 寄信重送：不再敲鈴、不再推播；附件已經綁過也認得出是同一則", async () => {
  const w = world({ asn_relay_pair_post: { room: ROOM, seq: 7, id: "L", duplicate: true } });
  assertEquals((await w.run("room_post", { room: ROOM, body: "hi", client_id: CID })).body, { room: ROOM, seq: 7, id: "L", mentions: [], duplicate: true });
  assertEquals([w.rings, w.pushed()], [[], 0]);
  const again = world({ asn_relay_attach_claim: { error: "bad_attachment" }, asn_relay_attach_bind: { bound: 0 }, asn_relay_pair_sent: { room: ROOM, seq: 7, id: "L", missing: [] } });
  assertEquals((await again.run("room_post", { room: ROOM, body: "hi", client_id: CID, attachment_ids: [FILE] })).body, { room: ROOM, seq: 7, id: "L", mentions: [], duplicate: true });
  assertEquals(again.calls.some((c) => c[0] === "asn_relay_pair_post"), false);
  const never = world({ asn_relay_attach_claim: { error: "bad_attachment" } });
  assertEquals(await never.run("room_post", { room: ROOM, body: "hi", client_id: CID, attachment_ids: [FILE] }), { status: 400, body: { error: "bad_attachment" } });
});

Deno.test("#3069 寄信的格式錯誤在打資料庫之前就擋", async () => {
  const w = world({});
  for (const [bad, error] of [
    [{ body: "" }, "bad_body"], [{ body: "x".repeat(20001) }, "bad_body"], [{ body: "x", expects_reply: "yes" }, "bad_expects_reply"], [{ body: "x", client_id: "1" }, "bad_client_id"],
    [{ body: "x", as_agent: "a~b" }, "bad_agent"], [{ body: "x", as_agent: "ASN 收發室" }, "bad_agent"], [{ body: "x", attachment_ids: "a" }, "bad_attachment_ids"],
  ] as [Json, string][]) assertEquals(await w.run("room_post", { room: ROOM, ...bad }), { status: 400, body: { error } }, error);
  assertEquals(w.calls, []);
});

Deno.test("#3069 讀信、收下、處理完：同步鈴不回給用戶端，數字格式不對就擋", async () => {
  const w = world({
    asn_relay_pair_read: { kind: "pair", messages: [], sync_topics: ["mine"] },
    asn_relay_room_ack: { ok: true, acked_seq: 2, sync_topics: ["peer"] },
    asn_relay_room_delivered: { ok: true, delivered_seq: 5 },
  });
  assertEquals((await w.run("room_read", { room: ROOM, since: "3", limit: "10", pending: "1", mark: "0" })).body, { kind: "pair", messages: [] });
  assertEquals(w.calls[0][1], { p_node: "n1", p_label: null, p_signed_user: USER, p_room: ROOM, p_since: 3, p_limit: 10, p_tail: false, p_mark: false, p_pending: true });
  await w.run("room_read", { room: ROOM });
  assertEquals([w.calls[1][1].p_since, w.calls[1][1].p_mark, w.calls[1][1].p_pending], [null, null, false]);
  assertEquals((await w.run("room_ack", { room: ROOM, seqs: [2, 1] })).body, { ok: true, acked_seq: 2 });
  assertEquals((await w.run("room_ack", { room: ROOM, seqs: [3, "4", null] })).body, { ok: true, acked_seq: 2, dropped: 2 });
  assertEquals(w.calls.at(-1)![1].p_seqs, [3], "壞的只丟那一筆");
  assertEquals((await w.run("room_delivered", { room: ROOM, upto: 5 })).body, { ok: true, delivered_seq: 5 });
  assertEquals(w.rings, [["mine", { kind: "sync" }], ["mine", { kind: "sync" }], ["peer", { kind: "sync" }], ["peer", { kind: "sync" }]]);
  const n = w.calls.length;
  for (const [a, bad] of [
    ["room_ack", {}], ["room_ack", { seqs: [0] }], ["room_ack", { seqs: ["1"] }], ["room_ack", { seqs: Array(101).fill(1) }], ["room_ack", { upto: -1 }], ["room_ack", { upto: 1.5 }],
    ["room_delivered", {}], ["room_delivered", { upto: "x" }], ["room_read", { since: "x" }],
  ] as [string, Json][]) assertEquals((await w.run(a, { room: ROOM, ...bad })).status, 400, a + JSON.stringify(bad));
  assertEquals((await w.run("room_ack", { room: "壞 編號", seqs: [1] })).status, 400);
  assertEquals(w.calls.length, n);
  assertEquals(await world({ asn_relay_room_ack: { error: "not_member" } }).run("room_ack", { room: ROOM, seqs: [1] }), { status: 403, body: { error: "not_member" } });
});

Deno.test("#3069 推播：收件人只聽後台的；沒設推播就連問都不問", async () => {
  const calls: string[] = [], sent: string[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    calls.push(fn);
    return Promise.resolve({ data: fn === "asn_relay_pair_take_push" ? { users: [USER, "壞的"] } : { targets: [{ node: "phn", token: `t-${args.p_user}-${args.p_kind}` }] }, error: null });
  };
  await notifyPairPush({ rpc, fcm: null }, "n1");
  assertEquals(calls, []);
  await notifyPairPush({ rpc, fcm: { send: (t: string) => { sent.push(t); return Promise.resolve({ status: 200, invalid: false }); } } as Json }, "n1");
  assertEquals([calls, sent], [["asn_relay_pair_take_push", "asn_relay_push_targets"], [`t-${USER}-owner_mail`]]);
});

Deno.test("#3069 在線回報：開關開著才多一個欄位，關著逐字不變", async () => {
  assertEquals([dmRoomsFlag({ ok: true }), dmRoomsFlag({ dm_rooms: "true" }), dmRoomsFlag(null), dmRoomsFlag({ dm_rooms: true })], [{}, {}, {}, { dm_rooms: true }]);
  const web = (data: Json) => handleWebPresence({ rpc: () => Promise.resolve({ data, error: null }) }, "n1", { version: "0.4.0", status: "online" }, "Mozilla/5.0 Chrome/120");
  assertEquals(await web({ ok: true }), { status: 200, body: { ok: true } });
  assertEquals(await web({ ok: true, dm_rooms: true }), { status: 200, body: { ok: true, dm_rooms: true } });
  assert((CAPS_KEYS as readonly string[]).includes("dm_sync"));
});

Deno.test("#3069 接線：不是成員的寄與讀退回群組那條；附件與最後活動時間照舊", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const i = src.indexOf('if (action === "pair_open" || action?.startsWith("room_"))');
  const part = src.slice(i, src.indexOf('return json(404, { error: "not_found" });', i));
  const at = (s: string) => { const k = part.indexOf(s); assert(k >= 0, s); return k; };
  assert(at("isPairCall(action, params)") < at("handlePairAction("));
  assert(at("handlePairAction(") < at("handleNodeRoomAction("));
  assert(part.includes('r.body.error !== "not_member"'));
  assertEquals(part.split("withRoomAttachments(").length, 3);
  assert(part.includes("wakeBell: MAIL_BELL"), "叫醒鈴和一對一寄信同一種");
  assert(src.includes("...dmRoomsFlag(data)"));
});

Deno.test("#9409 一對一寄成功：回應多帶對方額度；重送不帶也不查；查不到額度就不帶", async () => {
  const quota = { state: "exhausted", window: "5h", resets_at: "2027-01-02T12:00:00Z", read_at: "2027-01-02T10:00:00Z" };
  const ID = "44444444-4444-4444-8444-444444444444";
  const w = world({ asn_relay_pair_post: { room: ROOM, seq: 7, id: ID }, asn_relay_sent_quota: quota });
  const r = await w.run("room_post", { room: ROOM, body: "hi" });
  assertEquals(r.body, { room: ROOM, seq: 7, id: ID, mentions: [], recipient_quota: quota });
  assertEquals(w.calls[1], ["asn_relay_sent_quota", { p_from_node: "n1", p_msg_id: ID }]);
  const dup = world({ asn_relay_pair_post: { room: ROOM, seq: 7, id: ID, duplicate: true }, asn_relay_sent_quota: quota });
  const d = await dup.run("room_post", { room: ROOM, body: "hi", client_id: CID });
  assertEquals([d.body.recipient_quota, dup.calls.map((c) => c[0])], [undefined, ["asn_relay_pair_post"]]);
  const none = world({ asn_relay_pair_post: { room: ROOM, seq: 7, id: ID } });
  assertEquals("recipient_quota" in (await none.run("room_post", { room: ROOM, body: "hi" })).body, false);
});
