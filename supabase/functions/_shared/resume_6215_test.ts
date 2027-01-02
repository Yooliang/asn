import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  callerKeys, handleResume, parseResumeCursor, RESUME_ACTION, RESUME_CURSOR_ROOMS_MAX, RESUME_MAIL_LIMIT, RESUME_ROOM_LIMIT, RESUME_ROOMS_PER_CALL,
  type ResumeDeps,
} from "./resume.ts";
import { readNodeInbox } from "./inbox_exclude.ts";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";
import { gateWebRequest, WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS, type WebDeps } from "./web_session.ts";

const ME = "wrk9b2";
const OTHER = "oth3c4";
const USER = "99999999-9999-4999-8999-999999999999";
const at = (i: number) => `2026-12-24T01:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.${String(100000 + i).slice(-6)}+00:00`;
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

type Mail = { id: string; created_at: string; to_node: string; body: string };
type RoomFake = { id: string; mine: string[]; seqs: number[] };
type Call = { fn: string; args: Record<string, unknown> };

function fakeDb(mail: Mail[], rooms: RoomFake[], fail: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    if (fn in fail) return Promise.resolve({ data: fail[fn], error: null });
    if (fn === "asn_relay_inbox") {
      const after = args.p_after_at ? `${args.p_after_at}|${args.p_after_id}` : null;
      const rows = mail.filter((m) => m.to_node === args.p_node && (after === null || `${m.created_at}|${m.id}` > after))
        .sort((a, b) => (`${a.created_at}|${a.id}` < `${b.created_at}|${b.id}` ? -1 : 1))
        .slice(0, typeof args.p_limit === "number" ? args.p_limit : 50);
      return Promise.resolve({ data: rows, error: null });
    }
    if (fn === "asn_relay_room_list" || fn === "asn_relay_group_list") {
      return Promise.resolve({
        data: { rooms: rooms.map((r) => ({ id: r.id, last_seq: r.seqs.length ? Math.max(...r.seqs) : 0, mine: r.mine.map((member) => ({ member })) })) },
        error: null,
      });
    }
    if (fn === "asn_relay_room_read" || fn === "asn_relay_group_read") {
      const r = rooms.find((x) => x.id === args.p_room);
      if (!r) return Promise.resolve({ data: { error: "not_member" }, error: null });
      const since = Number(args.p_since ?? 0);
      const seqs = r.seqs.filter((s) => s > since).sort((a, b) => a - b).slice(0, Number(args.p_limit ?? 50));
      const messages = seqs.map((seq) => ({ seq, from: "x:other", trust: "member", body: `${r.id}#${seq}`, mentions: [], at: at(seq), from_kind: "system" }));
      return Promise.resolve({ data: { messages, last_seq: r.seqs.length ? Math.max(...r.seqs) : 0, key: ME }, error: null });
    }
    if (fn === "asn_relay_attach_for") return Promise.resolve({ data: [], error: null });
    return Promise.resolve({ data: null, error: { message: "unexpected " + fn } });
  };
  const room: RoomDeps = { rpc, ring: () => Promise.resolve(), rosterHas: () => Promise.resolve(true) };
  const deps: ResumeDeps = { rpc, room, signed: null };
  return { deps, calls };
}

const mailOf = (n: number, node = ME, from = 0): Mail[] =>
  Array.from({ length: n }, (_, i) => ({ id: uuid(from + i), created_at: at(from + i), to_node: node, body: `信${from + i}` }));

Deno.test("#6215 游標：沒帶等於全部重拉；版本、信的游標、房間編號與序號不合格都回 null", () => {
  assertEquals(parseResumeCursor(undefined), { v: 1, mail: null, rooms: {} });
  assertEquals(parseResumeCursor(null), { v: 1, mail: null, rooms: {} });
  const ok = { v: 1 as const, mail: { at: at(3), id: uuid(3) }, rooms: { r1: 4, r2: 0 } };
  assertEquals(parseResumeCursor(ok), ok);
  assertEquals(parseResumeCursor({ v: 1 }), { v: 1, mail: null, rooms: {} });
  for (
    const bad of [
      { v: 2 }, { mail: null }, [], "x", { v: 1, mail: { at: "昨天", id: uuid(1) } }, { v: 1, mail: { at: at(1), id: "x" } }, { v: 1, mail: { at: at(1) } },
      { v: 1, rooms: { "a~b": 1 } }, { v: 1, rooms: { r1: -1 } }, { v: 1, rooms: { r1: 1.5 } }, { v: 1, rooms: { r1: "3" } }, { v: 1, rooms: [] },
    ]
  ) assertEquals(parseResumeCursor(bad), null, JSON.stringify(bad));
  const many = Object.fromEntries(Array.from({ length: RESUME_CURSOR_ROOMS_MAX + 1 }, (_, i) => [`r${i}`, 1]));
  assertEquals(parseResumeCursor({ v: 1, rooms: many }), null);
});

Deno.test("#6215 游標壞了回 400 bad_cursor，不打資料庫", async () => {
  const f = fakeDb(mailOf(2), []);
  const r = await handleResume(f.deps, { id: ME }, { cursor: { v: 9 } });
  assertEquals(r, { status: 400, body: { error: "bad_cursor" } });
  assertEquals(f.calls.length, 0);
});

Deno.test("#6215 一次取回：信舊到新、群組依序號、回新游標；用舊游標再拉只拿斷線後的，不重複", async () => {
  const mail = mailOf(3);
  const rooms: RoomFake[] = [{ id: "rB", mine: [ME], seqs: [1, 2] }, { id: "rA", mine: [`${ME}~p01`, ME], seqs: [1, 2, 3] }];
  const f = fakeDb(mail, rooms);
  const first = await handleResume(f.deps, { id: ME }, {});
  assertEquals(first.status, 200);
  assertEquals(first.body.mail.map((m: Mail) => m.body), ["信0", "信1", "信2"]);
  assertEquals(first.body.rooms.map((r: { room: string; messages: { seq: number }[] }) => [r.room, r.messages.map((m) => m.seq)]), [["rA", [1, 2, 3]], ["rB", [1, 2]]]);
  assertEquals(first.body.cursor, { v: 1, mail: { at: at(2), id: uuid(2) }, rooms: { rA: 3, rB: 2 } });
  assertEquals(first.body.has_more, false);

  mail.push(...mailOf(2, ME, 3));
  rooms[0].seqs.push(3, 4);
  const again = await handleResume(f.deps, { id: ME }, { cursor: first.body.cursor });
  assertEquals(again.body.mail.map((m: Mail) => m.body), ["信3", "信4"]);
  assertEquals(again.body.rooms.map((r: { room: string; messages: { seq: number }[] }) => [r.room, r.messages.map((m) => m.seq)]), [["rB", [3, 4]]]);
  assertEquals(again.body.cursor, { v: 1, mail: { at: at(4), id: uuid(4) }, rooms: { rA: 3, rB: 4 } });

  const idle = await handleResume(f.deps, { id: ME }, { cursor: again.body.cursor });
  assertEquals([idle.body.mail.length, idle.body.rooms.length, idle.body.has_more], [0, 0, false]);
  assertEquals(idle.body.cursor, again.body.cursor);
});

async function pullAll(f: ReturnType<typeof fakeDb>) {
  const mail: string[] = [];
  const room: string[] = [];
  let cursor: unknown = undefined;
  let rounds = 0;
  for (;;) {
    const r = await handleResume(f.deps, { id: ME }, cursor === undefined ? {} : { cursor });
    assertEquals(r.status, 200);
    mail.push(...r.body.mail.map((m: Mail) => m.body));
    for (const x of r.body.rooms) room.push(...x.messages.map((m: { body: string }) => m.body));
    assert(r.body.rooms.length <= RESUME_ROOMS_PER_CALL);
    cursor = r.body.cursor;
    rounds++;
    if (!r.body.has_more) return { mail, room, rounds };
    assert(rounds < 10, "續拉沒有收斂");
  }
}

Deno.test("#6215 分批（信）：超過一頁帶 has_more，照新游標續拉到完，舊到新、不漏不重複", async () => {
  const mail = mailOf(RESUME_MAIL_LIMIT * 2 + 7);
  const got = await pullAll(fakeDb(mail, []));
  assertEquals(got.rounds, 3);
  assertEquals(got.mail, mail.map((m) => m.body));
});

Deno.test("#6215 分批（群組）：落後的群組超過一批、單一群組超過一頁都帶 has_more，續拉到完不漏不重複", async () => {
  const rooms: RoomFake[] = Array.from({ length: RESUME_ROOMS_PER_CALL + 3 }, (_, i) => ({
    id: `r${String(i).padStart(2, "0")}`, mine: [ME], seqs: Array.from({ length: i === RESUME_ROOMS_PER_CALL + 2 ? RESUME_ROOM_LIMIT + 5 : 2 }, (_, k) => k + 1),
  }));
  const got = await pullAll(fakeDb([], rooms));
  assertEquals(got.rounds, 3);
  const want = rooms.flatMap((x) => x.seqs.map((s) => `${x.id}#${s}`));
  assertEquals([...got.room].sort(), [...want].sort());
  assertEquals(new Set(got.room).size, got.room.length);
});

Deno.test("#6215 授權：信一律用金鑰所屬節點查，請求帶別的節點也沒用；只讀呼叫者那把成員鍵所在的群組", async () => {
  const rooms: RoomFake[] = [
    { id: "rMine", mine: [ME], seqs: [1] },
    { id: "rAgent", mine: [`${ME}~p01`], seqs: [1] },
    { id: "rUser", mine: [`~u:${USER}`], seqs: [1] },
  ];
  const f = fakeDb([...mailOf(1, OTHER), ...mailOf(1, ME, 5)], rooms);
  const r = await handleResume(f.deps, { id: ME }, { node: OTHER, p_node: OTHER, cursor: { v: 1 } });
  assertEquals(r.body.mail.map((m: Mail) => m.to_node), [ME]);
  assertEquals(r.body.rooms.map((x: { room: string }) => x.room), ["rMine"]);
  assert(f.calls.filter((c) => c.fn !== "asn_relay_attach_for").every((c) => c.args.p_node === ME));

  const asAgent = await handleResume(f.deps, { id: ME }, { as_agent: "p01" });
  assertEquals(asAgent.body.rooms.map((x: { room: string }) => x.room), ["rAgent"]);
  const signed = await handleResume({ ...f.deps, signed: USER }, { id: ME }, {});
  assertEquals(signed.body.rooms.map((x: { room: string }) => x.room), ["rMine", "rUser"]);
  assertEquals(callerKeys(ME, null, null), [ME]);
  assertEquals(callerKeys(ME, "p01", USER), [`${ME}~p01`]);
});

Deno.test("#6215 視窗名不合格：跟 room_read 一樣回 400，連信都還沒讀（不蓋 delivered_at）", async () => {
  const f = fakeDb(mailOf(1), []);
  const r = await handleResume(f.deps, { id: ME }, { as_agent: "a~b" });
  assertEquals(r.status, 400);
  assert(!f.calls.some((c) => c.fn === "asn_relay_inbox"));
});

Deno.test("#6215 出錯不吞：群組列表或某個群組讀不到照原樣回錯，信讀不到回 500；不回一半當成功", async () => {
  const forbidden = fakeDb(mailOf(1), [], { asn_relay_room_list: { error: "forbidden" } });
  assertEquals((await handleResume(forbidden.deps, { id: ME }, {})).status, 403);
  const gone = fakeDb(mailOf(1), [{ id: "r1", mine: [ME], seqs: [1] }], { asn_relay_room_read: { error: "not_member" } });
  const r = await handleResume(gone.deps, { id: ME }, {});
  assertEquals(r, { status: 403, body: { error: "not_member" } });
  const broken = fakeDb([], []);
  const rpc = broken.deps.rpc;
  broken.deps.rpc = (fn, args) => fn === "asn_relay_inbox" ? Promise.resolve({ data: null, error: { message: "no function" } }) : rpc(fn, args);
  assertEquals(await handleResume(broken.deps, { id: ME }, {}), { status: 500, body: { error: "internal" } });
});

Deno.test("#6215 與 HTTPS 入口同一份：信的內容等於 inbox 的讀法、群組訊息等於 room_read 帶同一個 since 的結果", async () => {
  const rooms: RoomFake[] = [{ id: "r1", mine: [ME], seqs: [1, 2, 3, 4] }];
  const f = fakeDb(mailOf(4), rooms);
  const r = await handleResume(f.deps, { id: ME }, { cursor: { v: 1, mail: { at: at(1), id: uuid(1) }, rooms: { r1: 2 } } });
  const inbox = await readNodeInbox(f.deps.rpc, ME, null, { after: { at: at(1), id: uuid(1) }, limit: RESUME_MAIL_LIMIT });
  assertEquals(r.body.mail, inbox.data);
  const read = await handleNodeRoomAction(f.deps.room, { id: ME }, "room_read", { room: "r1", since: 2, limit: RESUME_ROOM_LIMIT });
  assertEquals(r.body.rooms[0].messages, read.body.messages);
  const inboxCalls = f.calls.filter((c) => c.fn === "asn_relay_inbox").map((c) => c.args);
  assertEquals(inboxCalls[0], { p_node: ME, p_after_at: at(1), p_after_id: uuid(1), p_limit: RESUME_MAIL_LIMIT });
  const readCalls = f.calls.filter((c) => c.fn === "asn_relay_room_read").map((c) => c.args);
  assertEquals(readCalls[0], readCalls[1]);
  assertEquals(readCalls[0].p_mark, null);
});

Deno.test("#6215 網頁路線：resume 跟 inbox、room_read 一樣放行、同為 A 級；不在禁止清單", async () => {
  const deps: WebDeps = {
    origins: ["https://web.example.test"],
    verifyJwt: () => Promise.resolve({ id: USER, email: null, name: null, sessionId: "11111111-1111-4111-8111-111111111111" }),
    sha256Hex: (s) => Promise.resolve("h(" + s + ")"),
    rpc: () => Promise.resolve({ data: { node: { id: "nweb0001", bell_topic: "b", role: "member", tenant_id: null }, created: false }, error: null }),
  };
  const gate = await gateWebRequest(deps, {
    action: RESUME_ACTION, origin: "https://web.example.test", hasKey: false, device: "d".repeat(32), userHeader: "Bearer a.b.c-token-0123456789", userAgent: "Chrome/130",
  });
  assertEquals(gate.kind, "web");
  for (const a of ["inbox", "room_read", RESUME_ACTION]) {
    assert(WEB_ALLOWED_ACTIONS.has(a) && !WEB_DENIED_ACTIONS.has(a), a);
    assert(WEB_ACTION_LEVELS.A.includes(a), a);
  }
});

Deno.test("#6215 relay/index.ts：resume 只收 POST、身分用金鑰或網頁閘道驗過的節點、群組讀取照 room_ 動作帶本人簽章", async () => {
  const src = (await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url))).replace(/\r\n/g, "\n");
  const i = src.indexOf("if (action === RESUME_ACTION) {");
  assert(i > src.indexOf("const me = nodes[0]"), "在節點驗證之後");
  const block = src.slice(i, src.indexOf("\n  }\n", i));
  assert(block.includes('if (req.method !== "POST") return json(405, { error: "method_not_allowed" });'));
  assert(block.includes("signedUserState(accountDeps.verifyJwt, req.headers.get(SIGN_HEADER))"));
  assert(block.includes("room.rpc = signedRpc("));
  assert(block.includes("handleResumeMarks({ rpc, room, signed, signState, web: web !== null, report }, me,"));
});

Deno.test("#7698 查附件失敗：這次補漏算失敗，不推游標，下次連附件一起拿", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const run = (which: "p_room" | "p_message_ids") => {
    const rpc = (fn: string, args: Record<string, unknown>) => {
      if (fn === "asn_relay_room_list") return Promise.resolve({ data: { rooms: [{ id: "r1", last_seq: 2, mine: [{ member: "H" }] }] }, error: null });
      if (fn === "asn_relay_room_read") return Promise.resolve({ data: { messages: [{ seq: 2, from: "x:o", body: "b", mentions: [], from_kind: "system" }], last_seq: 2, key: "H" }, error: null });
      if (fn === "asn_relay_inbox") return Promise.resolve({ data: [{ id, created_at: "2026-12-24T00:00:00Z", body: "信" }], error: null });
      return Promise.resolve(fn === "asn_relay_attach_for" && args[which] ? { data: null, error: { code: "57014" } } : { data: [], error: null });
    };
    const room: RoomDeps = { rpc, ring: () => Promise.resolve(), rosterHas: () => Promise.resolve(true) };
    return handleResume({ rpc, room, signed: null }, { id: "H" }, {});
  };
  for (const which of ["p_room", "p_message_ids"] as const) assertEquals(await run(which), { status: 500, body: { error: "internal" } });
});
