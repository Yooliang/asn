import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { handleResumeMarks, MARK_KINDS, type MarkDeps, markOf, parseMarks, roomsWithoutNews } from "./resume_marks.ts";
import { handleResume } from "./resume.ts";
import { readMembers } from "./member_list.ts";
import type { RoomDeps } from "./rooms.ts";
import { relayCall } from "./relay_entry_testkit.ts";

const ME = { id: "wrk9b2", tenant_id: "aaaaaaaa-0000-0000-0000-000000000001" };
const USER = "99999999-9999-4999-8999-999999999999";
const WAIT = { launch: false, partner_op: true, acct_switch: false, secret_req: true, term_req: false, view_req: false, perm_req: true };
const ACCOUNTS = { now: "n1", accounts: [{ vendor: "claude", account: "a@x.y", plan: "max", windows: [{ name: "weekly", left_pct: 80, resets_at: "r", read_at: "t1", read_node: "A" }], seen_at: "s1", seen_node: "A", nodes: [{ node: "A", current: true, reported_at: "p1", login_failed: false }] }] };

type Reply = { data: unknown; error: unknown };
type Answer = Reply | (() => Reply) | (() => Promise<Reply>);
const ok = (data: unknown): Reply => ({ data, error: null });
const broken = (code = "XX000"): Reply => ({ data: null, error: { code } });

function rig(over: Record<string, Answer> = {}, opt: { signed?: string | null; signState?: MarkDeps["signState"]; web?: boolean; report?: MarkDeps["report"] } = {}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const answers: Record<string, Answer> = {
    asn_relay_inbox: ok([]),
    asn_relay_room_list: ok({ rooms: [{ id: "r1", name: "專案", last_seq: 0, mine: [{ member: ME.id, read_seq: 0, unread: 0 }], members: [] }] }),
    asn_relay_list: ok([{ id: ME.id, name: "工作機", last_seen_at: "2026-12-29T00:00:00Z", agents: [{ name: "小文", partner_id: "p_1", status: "idle" }] }]),
    asn_relay_partner_statuses: ok({}),
    asn_relay_launchers: ok({ machines: [], launches: [] }),
    asn_account_device_prefs: ok({ prefs: { rev: 1 } }),
    asn_account_chat_pins: ok({ pins: { rev: 1 } }),
    asn_account_projects: ok({ projects: { rev: 1 }, owner: "t" }),
    asn_relay_acct_roster: ok(ACCOUNTS),
    asn_relay_resume_waiting: ok(WAIT),
    asn_relay_roster_keep: ok({ kept: true }),
    ...over,
  };
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    const a = answers[fn];
    if (!a) return broken("unexpected " + fn);
    return typeof a === "function" ? await a() : a;
  };
  const room: RoomDeps = { rpc, ring: () => Promise.resolve(), rosterHas: () => Promise.resolve(true) };
  const deps: MarkDeps = { rpc, room, signed: opt.signed === undefined ? USER : opt.signed, signState: opt.signState ?? (opt.signed === null ? "absent" : "valid"), web: opt.web ?? false, report: opt.report ?? (() => Promise.resolve({ status: 500, body: { error: "unexpected" } })) };
  return { deps, calls, ask: (params: Record<string, unknown>) => handleResumeMarks(deps, ME, params) };
}

async function quiet<T>(run: () => Promise<T>): Promise<{ got: T; logs: string[] }> {
  const logs: string[] = [];
  const { error, warn } = console;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  try {
    return { got: await run(), logs };
  } finally {
    console.error = error;
    console.warn = warn;
  }
}

Deno.test("#8822 不帶 marks：回應和打資料庫的次數逐字跟原本一樣，附帶的在線與名單也不理", async () => {
  const before = rig(), after = rig();
  const plain = await handleResume(before.deps, ME, {});
  const extra = await after.ask({ presence: { status: "online" }, roster_names: ["小文"] });
  assertEquals(JSON.stringify(extra), JSON.stringify(plain));
  assertEquals(after.calls, before.calls);
  assertEquals(JSON.stringify(await rig().ask({ marks: null })), JSON.stringify(plain));
  const nulls = rig();
  const r = await nulls.ask({ marks: {}, presence: null, roster_names: null });
  assertEquals([r.status, "presence" in r.body, "roster_kept" in r.body], [200, false, false], "選填的帶 null 當沒帶");
});

Deno.test("#8822 marks 格式：要是物件，每樣是 64 字以內的字串；認不得的種類不理；名單名字要是字串陣列；不對回 bad_marks、什麼都不做", async () => {
  assertEquals(parseMarks({}), {});
  assertEquals(parseMarks({ roster: "a", chat_pins: null, 以後的: 3 }), { roster: "a" });
  for (const bad of [[], "x", 3, { roster: 3 }, { rooms: "x".repeat(65) }]) assertEquals(parseMarks(bad), "bad", JSON.stringify(bad));
  for (const bad of [{ marks: [] }, { marks: {}, roster_names: "小文" }, { marks: {}, roster_names: [3] }, { marks: {}, only_marks: 1 }, { marks: {}, roster_names: Array.from({ length: 101 }, String) }]) {
    const r = rig();
    assertEquals(await r.ask(bad), { status: 400, body: { error: "bad_marks" } });
    assertEquals(r.calls, []);
  }
  const r = rig();
  assertEquals((await r.ask({ marks: {}, roster_names: ["小文"], cursor: { v: 9 } })).body, { error: "bad_cursor" });
  assertEquals(r.calls, [], "游標不對時不算在線");
});

Deno.test("#8822 第一次帶空的 marks：七樣都給現在的版本；照著再問就都沒變；每樣都走現有的讀取函式", async () => {
  const r = rig();
  const first = await r.ask({ marks: {} });
  assertEquals([Object.keys(first.body.changed), first.body.known], [[...MARK_KINDS], [...MARK_KINDS]]);
  for (const v of Object.values(first.body.changed)) assert(/^[0-9a-f]{32}$/.test(String(v)));
  assertEquals("unsure" in first.body || "presence" in first.body || "roster_kept" in first.body, false);
  const again = (await r.ask({ marks: first.body.changed })).body;
  assertEquals([again.changed, again.known], [{}, [...MARK_KINDS]], "沒變的也要說認得，用戶端才分得出沒變和沒讀");
  const by = (fn: string) => r.calls.find((c) => c.fn === fn)?.args;
  assertEquals(by("asn_relay_list"), { p_tenant: ME.tenant_id });
  assertEquals(by("asn_relay_launchers"), { p_actor: ME.id, p_ids: null, p_signed_user: USER });
  assertEquals(by("asn_account_device_prefs"), { p_user: USER, p_prefs: null });
  assertEquals(by("asn_account_chat_pins"), { p_user: USER, p_pins: null });
  assertEquals(by("asn_account_projects"), { p_user: USER, p_projects: null, p_have: null });
  assertEquals(by("asn_relay_acct_roster"), { p_actor: ME.id, p_signed_user: USER });
  assertEquals(by("asn_relay_resume_waiting"), { p_node: ME.id, p_signed_user: USER });
  assertEquals(r.calls.filter((c) => c.fn === "asn_relay_room_list").length, 2, "群組清單沿用補漏那一次讀到的，不另外再讀");
});

Deno.test("#8822 版本：一直在走的時間、鍵的先後、群組先後和訊息那幾欄不算變；其他欄位變了就算", async () => {
  const roster = [{ id: "A", name: "甲", last_seen_at: 1, asn: [{ updated_at: 1, status: "online" }], agents: [{ name: "x", last_active_at: 1, usage: { age_s: 1, here: 5 } }] }];
  const later = [{ name: "甲", id: "A", last_seen_at: 2, asn: [{ status: "online", updated_at: 9 }], agents: [{ usage: { here: 5, age_s: 9 }, last_active_at: 7, name: "x" }] }];
  assertEquals(await markOf(later), await markOf(roster));
  assertNotEquals(await markOf([{ ...roster[0], name: "乙" }]), await markOf(roster));
  const machine = (launcher_at: number, online = true) => ({ machines: [{ node: "A", launcher: {}, launcher_at, online }], launches: [] });
  assertEquals(await markOf(machine(9)), await markOf(machine(1)), "同一份啟動設定再報一次不算變");
  assertNotEquals(await markOf(machine(1, false)), await markOf(machine(1)));
  const room = (id: string, over = {}) => ({ id, name: id, last_seq: 1, last_body: "a", last_at: 1, last_from: "x", last_from_name: "甲", last_from_kind: "ai", mine: [{ member: "m", read_seq: 1, unread: 0 }], ...over });
  const mark = async (rooms: unknown[], caughtUp = ["r1", "r2"]) => {
    const c = roomsWithoutNews({ rooms, left_rooms: [] }, caughtUp);
    assert(c.is === "content");
    return await markOf(c.value);
  };
  const same = await mark([room("r1"), room("r2")]);
  const news = { last_seq: 5, last_body: "新的", last_at: 9, last_from: "y", last_from_name: "乙", last_from_kind: "human", mine: [{ member: "m", read_seq: 1, unread: 4 }] };
  assertEquals(await mark([room("r2", news), room("r1")]), same);
  assertNotEquals(await mark([room("r1", { mine: [{ member: "m", read_seq: 3, unread: 0 }] }), room("r2")]), same, "在別台讀過要算變");
  assertNotEquals(await mark([room("r1")]), same);
  const uncovered = await mark([room("r1"), room("r2")], ["r1"]);
  assertNotEquals(await mark([room("r1"), room("r2", news)], ["r1"]), uncovered, "這次沒有補訊息的群組，有新訊息要說變了");
});

Deno.test("#8822 帳號名單：回報時間往前走不算變；額度數字、重新讀過、登入失效、換帳號都算", async () => {
  const mark = async (body: unknown) => (await rig({ asn_relay_acct_roster: ok(body) }).ask({ marks: {} })).body.changed.accounts;
  const with1 = (over: Record<string, unknown>, node = {}, win = {}) => {
    const a = ACCOUNTS.accounts[0];
    return { now: "n2", accounts: [{ ...a, windows: [{ ...a.windows[0], ...win }], nodes: [{ ...a.nodes[0], ...node }], ...over }] };
  };
  const same = await mark(ACCOUNTS);
  assertEquals(await mark(with1({ seen_at: "s2", seen_node: "B" }, { reported_at: "p2" })), same);
  for (const other of [with1({ plan: "pro" }), with1({}, { login_failed: true }), with1({}, { current: false }), with1({}, {}, { left_pct: 79 }), with1({}, {}, { read_at: "t2" }), { now: "n1", accounts: [] }]) {
    assertNotEquals(await mark(other), same, JSON.stringify(other));
  }
  const bare = (seen_at: string, reported_at = "p1") => with1({ windows: [], seen_at }, { reported_at });
  assertEquals(await mark(bare("s1", "p2")), await mark(bare("s1")));
  assertNotEquals(await mark(bare("s2")), await mark(bare("s1")), "沒有額度數字的帳號，畫面上的多久前看的是 seen_at");
});

Deno.test("#8822 本來就不能讀的那幾樣不列；讀失敗的寫進 unsure 並記 log，不說成沒變，其他樣照答", async () => {
  const stranger = rig({ asn_relay_launchers: ok({ error: "forbidden" }) }, { signed: null });
  const a = await stranger.ask({ marks: {} });
  assertEquals([Object.keys(a.body.changed), a.body.known], [["roster", "rooms"], ["roster", "rooms"]]);
  assertEquals("unsure" in a.body, false);
  assertEquals(stranger.calls.some((c) => c.fn.startsWith("asn_account_") || c.fn === "asn_relay_acct_roster"), false, "沒有本人簽章就不讀帳號的設定");
  assertEquals("secret_req" in a.body.pending || "perm_req" in a.body.pending, false, "沒有本人簽章就答不出密碼和權限框，不說成沒有");
  assertEquals((await rig({ asn_relay_acct_roster: ok({ error: "forbidden" }) }).ask({ marks: {} })).body.unsure, undefined);
  assertEquals((await rig({ asn_account_device_prefs: ok({ error: "not_found" }) }).ask({ marks: {} })).body.unsure, undefined);

  for (const [fn, answer, want] of [
    ["asn_relay_list", broken(), "roster"],
    ["asn_relay_partner_statuses", broken(), "roster"],
    ["asn_relay_launchers", broken(), "launchers"],
    ["asn_account_device_prefs", broken(), "device_prefs"],
    ["asn_account_chat_pins", () => Promise.reject(new Error("net")), "chat_pins"],
    ["asn_relay_list", ok(null), "roster"],
    ["asn_relay_launchers", ok(null), "launchers"],
    ["asn_account_chat_pins", ok(null), "chat_pins"],
    ["asn_account_projects", broken(), "projects"],
    ["asn_account_projects", ok(null), "projects"],
    ["asn_relay_acct_roster", broken(), "accounts"],
    ["asn_relay_acct_roster", ok({ now: "n" }), "accounts"],
    ["asn_relay_resume_waiting", broken("PGRST202"), "pending"],
    ["asn_relay_resume_waiting", ok({ launch: true }), "pending"],
  ] as Array<[string, Answer, string]>) {
    const { got, logs } = await quiet(() => rig({ [fn]: answer }).ask({ marks: {} }));
    assertEquals([got.status, got.body.unsure], [200, [want]], fn);
    assertEquals(want in got.body.changed || (want === "pending" && "pending" in got.body), false, fn);
    assertEquals(Object.keys(got.body.changed).length, MARK_KINDS.length - (want === "pending" ? 0 : 1), fn);
    assertEquals(got.body.known, MARK_KINDS.filter((k) => k !== want), fn);
    assert(logs.length > 0, fn);
  }
});

Deno.test("#8822 簽章帶了卻沒驗過（憑證過期、驗證服務斷線）：跟本人有關的都說不確定，不說成沒變、沒有", async () => {
  const over = { asn_relay_launchers: ok({ error: "forbidden" }), asn_relay_resume_waiting: ok({ ...WAIT, secret_req: false, perm_req: false }) };
  const r = (await rig(over, { signed: null, signState: "invalid" }).ask({ marks: {} })).body;
  assertEquals(r.unsure, ["rooms", "launchers", "device_prefs", "chat_pins", "projects", "accounts", "secret_req", "term_req", "perm_req"]);
  const web = (await rig(over, { signed: null, signState: "invalid", web: true }).ask({ marks: {} })).body;
  assertEquals(web.unsure, ["rooms", "launchers", "device_prefs", "chat_pins", "projects", "term_req"], "網頁本來就不能問的不列");
  assertEquals([Object.keys(r.changed), Object.keys(r.pending)], [["roster"], ["launch", "partner_op", "acct_switch", "view_req"]]);
  const approved = (await rig({ ...over, asn_relay_resume_waiting: ok({ ...WAIT, secret_req: false, term_req: true }) }, { signed: null, signState: "invalid" }).ask({ marks: {} })).body;
  assertEquals([approved.pending.term_req, approved.unsure.includes("term_req")], [true, false], "這台等著拿的核准照說有");
});

Deno.test("#8822 補漏失敗時還沒動在線和名單：安裝要求只交一次，不能拿走了又沒回給電腦", async () => {
  for (const over of [{ asn_relay_inbox: broken() }, { asn_relay_room_list: broken() }, { asn_relay_room_list: ok({ rooms: [{ id: "r1", last_seq: 3, mine: [{ member: ME.id }] }] }), asn_relay_room_read: broken() }] as Record<string, Answer>[]) {
    let reported = 0;
    const r = rig(over, { report: () => { reported++; return Promise.resolve({ status: 200, body: {} }); } });
    const { got } = await quiet(() => r.ask({ marks: {}, presence: { status: "online" }, roster_names: ["小文"] }));
    assertEquals([got.status, reported, r.calls.some((c) => c.fn === "asn_relay_roster_keep")], [500, 0, false]);
  }
});

Deno.test("#8822 待辦：七種各回有沒有；網頁不回密碼和權限框，也不答帳號名單（網頁本來就不能問）", async () => {
  assertEquals((await rig().ask({ marks: {} })).body.pending, WAIT);
  const web = (await rig({}, { web: true }).ask({ marks: {} })).body;
  assertEquals(Object.keys(web.pending), ["launch", "partner_op", "acct_switch", "term_req", "view_req"]);
  assertEquals(["accounts" in web.changed, "projects" in web.changed, "unsure" in web], [false, true, false]);
});

Deno.test("#8823 only_marks：只回版本，不讀信箱和群組訊息，游標原樣放回；在線和名單照做；群組有新訊息要說變了", async () => {
  const at = (last_seq: number) => ok({ rooms: [{ id: "r1", name: "專案", last_seq, last_body: "x", mine: [{ member: ME.id, read_seq: 0, unread: last_seq }], members: [] }] });
  const cursor = { v: 1, mail: { at: "2026-12-29T00:00:00Z", id: USER }, rooms: { r1: 2 } };
  const r = rig({ asn_relay_room_list: at(3) }, { report: () => Promise.resolve({ status: 200, body: { ok: true } }) });
  const first = await r.ask({ marks: {}, only_marks: true, cursor, presence: { status: "online" }, roster_names: ["小文"] });
  const { v, mail, rooms, has_more, cursor: back, known, unsure, presence, roster_kept } = first.body;
  assertEquals([first.status, v, mail, rooms, has_more, back], [200, 1, [], [], false, cursor]);
  assertEquals([known, unsure, presence, roster_kept], [[...MARK_KINDS], undefined, { ok: true }, true]);
  assertEquals(first.body.pending, WAIT);
  assertEquals(r.calls.filter((c) => ["asn_relay_inbox", "asn_relay_room_read"].includes(c.fn)), []);
  const ask = async (seq: number) => Object.keys((await rig({ asn_relay_room_list: at(seq) }).ask({ marks: first.body.changed, only_marks: true })).body.changed);
  assertEquals([await ask(3), await ask(4)], [[], ["rooms"]], "這次沒有把訊息補給他，群組清單就不能說沒變");

  assertEquals((await rig().ask({ marks: {}, only_marks: true, cursor: { v: 9 } })).body, { error: "bad_cursor" });
  const { got, logs } = await quiet(() => rig({ asn_relay_room_list: broken() }).ask({ marks: {}, only_marks: true }));
  assertEquals([got.status, got.body.unsure, got.body.known], [200, ["rooms"], MARK_KINDS.filter((k) => k !== "rooms")]);
  assert(logs.length > 0);
  for (const off of [false, null]) {
    const full = rig();
    await full.ask({ marks: {}, only_marks: off });
    assert(full.calls.some((c) => c.fn === "asn_relay_inbox"), String(off));
  }
});

Deno.test("#8822 同一次也算在線回報：內容交給在線回報那條路，回應原樣放進 presence；失敗只在那一格說，補漏照回", async () => {
  const seen: unknown[] = [];
  const body = { window_name: "ASN", version: "0.4.27", status: "online", next_within: 600 };
  const good = rig({}, { report: (b) => { seen.push(b); return Promise.resolve({ status: 200, body: { ok: true, live_seconds: 600 } }); } });
  assertEquals((await good.ask({ marks: {}, presence: body })).body.presence, { ok: true, live_seconds: 600 });
  assertEquals(seen, [body]);
  const bad = await rig({}, { report: () => Promise.resolve({ status: 429, body: { error: "too_many" } }) }).ask({ marks: {}, presence: body });
  assertEquals([bad.status, bad.body.presence], [200, { error: "too_many", status: 429 }]);
  const { got, logs } = await quiet(() => rig({}, { report: () => Promise.reject(new Error("net")) }).ask({ marks: {}, presence: body }));
  assertEquals([got.status, got.body.presence, logs.length], [200, { error: "internal", status: 500 }, 1]);
});

Deno.test("#8822 同一次也算名單沒變：名字照名單回報的規則整理後比；對不上、出錯、資料庫還沒有，都回 false 讓用戶端整份回報", async () => {
  const r = rig();
  assertEquals((await r.ask({ marks: {}, roster_names: ["小文", "收發室", "", "長".repeat(61)] })).body.roster_kept, true);
  assertEquals(r.calls.find((c) => c.fn === "asn_relay_roster_keep"), { fn: "asn_relay_roster_keep", args: { p_node: ME.id, p_names: ["小文"] } }, "名單回報也不收的名字（保留字、空的、太長）先拿掉");
  for (const answer of [ok({ kept: false }), ok({ error: "forbidden" }), broken(), broken("PGRST202"), () => Promise.reject(new Error("net"))] as Answer[]) {
    const { got } = await quiet(() => rig({ asn_relay_roster_keep: answer }).ask({ marks: {}, roster_names: ["小文"] }));
    assertEquals([got.status, got.body.roster_kept], [200, false]);
  }
});

Deno.test("#8822 名單的讀法只有一份：網頁才帶 p_include_web；出錯原樣交回", async () => {
  const { deps, calls } = rig({ asn_relay_partner_statuses: broken() });
  const r = await readMembers(deps.rpc, ME, true);
  assertEquals([r.error, (r.members as unknown[]).length, r.statusError], [null, 1, { code: "XX000" }]);
  assertEquals(calls[0].args, { p_tenant: ME.tenant_id, p_include_web: true });
  assertEquals((await readMembers(rig({ asn_relay_list: broken() }).deps.rpc, ME, false)).error, { code: "XX000" });
});

Deno.test("#8822 整支進入點：補漏帶在線內容，跟直接打 asn_presence 寫進去的、回的一樣；不帶 marks 就不寫在線；在線被退時補漏照回", async () => {
  const body = { window_name: "ASN", version: "0.4.27", status: "online", next_within: 600, kind: "headless", caps: { dm_sync: 1 } };
  const run = async (action: string, sent: Record<string, unknown>, set: unknown = { ok: true, dm_rooms: true, bell_topics: ["bell-PHONE"] }) => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const bells: string[] = [];
    const data: Record<string, unknown> = {
      asn_relay_asn_presence_set: set, asn_relay_presence_live: { ok: true, live_seconds: 600 },
      asn_relay_asn_update_poll: { requested: true, request: "r1" }, asn_relay_setup_poll: { requested: false }, asn_relay_set_node_caps: { ok: true },
      asn_relay_room_list: { rooms: [] }, asn_relay_list: [], asn_relay_launchers: { machines: [], launches: [] },
      asn_relay_inbox: [], asn_relay_resume_waiting: WAIT, asn_relay_partner_statuses: {},
    };
    const r = await relayCall({
      rpc: (fn, args) => { calls.push([fn, args]); return Promise.resolve({ data: data[fn] ?? null, error: null }); },
      ring: (t) => { bells.push(t); return Promise.resolve(); },
      settle: true,
    }, { tenant: ME.tenant_id, node: ME.id }, action, sent);
    return { r, bells, presence: calls.filter(([fn]) => /presence|update_poll|setup_poll|node_caps/.test(fn)) };
  };
  const direct = await run("asn_presence", body);
  assertEquals([direct.r.body.live_seconds, direct.r.body.update_request, direct.bells], [600, "r1", ["bell-PHONE"]]);
  const inside = await run("resume", { marks: {}, presence: body });
  assertEquals([inside.r.status, inside.r.body.presence], [200, direct.r.body]);
  assertEquals([inside.presence, inside.bells], [direct.presence, direct.bells]);
  assertEquals((await run("resume", { presence: body })).presence, []);
  const refused = await run("resume", { marks: {}, presence: body }, { error: "too_many" });
  assertEquals([refused.r.status, refused.r.body.presence], [200, { error: "too_many", status: 429 }]);
  assertEquals((await run("resume", { marks: {}, presence: {} })).r.body.presence, { error: "bad_request", status: 400 });
});
