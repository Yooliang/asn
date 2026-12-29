import { assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { LINK_NEWS_NODES_MAX, pushNews, pushPrefsAgain } from "./link_push.ts";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const WHO = { tenant: TENANT, node: "PC1" };
const PATH = "/link/internal";
const NODES = "asn_relay_link_news_nodes";
const ROOM = "g0123456789ab";
const PRIVATE = "不能進記錄的字";

const b64u = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const JWT = `${b64u({ alg: "HS256" })}.${b64u({ sub: USER })}.sig`;
const KEY = { "x-relay-key": "test-node-key" };
const SIGNED = { ...KEY, "x-asn-user": `Bearer ${JWT}` };
const LOGIN = { authorization: `Bearer ${JWT}` };

type Case = {
  action: string; body: Record<string, unknown>; auth: Record<string, string>; rpc: string;
  changed: unknown; same: unknown; refused: unknown; to: Record<string, unknown>; frame: Record<string, unknown>;
};
const PREFS = { order: ["PC1"], shown: [], removed: [], rev: 7 };
const PINS = { pins: [{ id: "a", at: 1 }], unpinned: [], rev: 9 };
const LAUNCHER = { profiles: [{ id: "claude", label: PRIVATE }], cwd_allow: ["C:\\code"], max_per_hour: 6 };
const READ = { messages: [], last_seq: 5, key: `~u:${USER}`, reads: [], wakes: [] };
const CASES: Record<string, Case> = {
  launchers: {
    action: "roster", body: { agents: [], launcher: LAUNCHER }, auth: KEY, rpc: "asn_relay_set_launcher",
    changed: { ok: true, changed: true }, same: { ok: true, changed: false }, refused: { error: "bad_request", changed: true },
    to: { p_from: "PC1" }, frame: { kind: "launchers" },
  },
  device_prefs: {
    action: "account_device_prefs", body: { prefs: PREFS }, auth: LOGIN, rpc: "asn_account_device_prefs",
    changed: { prefs: PREFS, changed: true }, same: { prefs: PREFS }, refused: { error: "rate_limited", changed: true },
    to: { p_user: USER }, frame: { kind: "device_prefs", rev: 7 },
  },
  chat_pins: {
    action: "account_chat_pins", body: { pins: PINS }, auth: LOGIN, rpc: "asn_account_chat_pins",
    changed: { pins: PINS, changed: true }, same: { pins: PINS, stale: true }, refused: { error: "rate_limited", changed: true },
    to: { p_user: USER }, frame: { kind: "chat_pins", rev: 9 },
  },
  room_seen: {
    action: "room_read", body: { room: ROOM, mark: true }, auth: SIGNED, rpc: "asn_relay_group_read",
    changed: { ...READ, seen_seq: 5 }, same: READ, refused: { error: "not_member", seen_seq: 5 },
    to: { p_user: USER, p_from: "PC1" }, frame: { kind: "room_seen", room: ROOM, read_seq: 5 },
  },
};

type Answers = { rosterTopics?: string[]; nodes?: unknown; nodesError?: unknown; internal?: () => Response };

function fake(c: Case, answer: unknown, error: unknown = null, more: Answers = {}) {
  const asked: unknown[] = [];
  const bells: unknown[] = [];
  const pushed: Record<string, unknown>[] = [];
  const deps: EntryFake = {
    rpc: (fn, args) => {
      if (fn === NODES) {
        asked.push(args);
        return Promise.resolve({ data: more.nodes ?? [{ tenant: TENANT, nodes: ["PHONE", "WEB1"] }], error: more.nodesError ?? null });
      }
      if (fn === "asn_relay_roster") return Promise.resolve({ data: { count: 0, bell_topics: more.rosterTopics ?? [] }, error: null });
      return Promise.resolve({ data: fn === c.rpc ? answer : null, error: fn === c.rpc ? error : null });
    },
    ring: (topic, payload) => { bells.push([topic, payload]); return Promise.resolve(); },
    other: async (path, req) => {
      if (path === "/auth/v1/user") return Response.json({ id: USER, email: "a@example.com", user_metadata: {} });
      if (path !== PATH) return null;
      pushed.push(await req.json());
      return more.internal?.() ?? Response.json({ ok: true, delivered: 1 });
    },
    settle: true,
  };
  return { deps, asked, bells, pushed };
}

async function run(on: boolean, f: ReturnType<typeof fake>, c: Case) {
  const vars = { [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://relay.test" + PATH };
  const real = { warn: console.warn, error: console.error };
  const lines: string[] = [];
  console.warn = console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  for (const [k, v] of Object.entries(vars)) on ? Deno.env.set(k, v) : Deno.env.delete(k);
  try {
    return { reply: await relayCall(f.deps, WHO, c.action, c.body, c.auth), lines };
  } finally {
    Object.assign(console, real);
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  }
}

const news = (frame: Record<string, unknown>) => ({ v: 1, op: "news", nodes: ["PHONE", "WEB1"], frame: { v: 1, t: "bell", ...frame } });
const newsOf = (f: ReturnType<typeof fake>) => f.pushed.filter((p) => p.op === "news");

for (const [kind, c] of Object.entries(CASES)) {
  Deno.test(`#8821 整支進入點 ${kind}：真的有變只通知一次，不敲原本的門鈴，回應不多帶東西`, async () => {
    const f = fake(c, c.changed), quiet = fake(c, c.same);
    const { reply } = await run(true, f, c);
    assertEquals(reply.status, 200, JSON.stringify(reply.body));
    assertEquals([f.asked, newsOf(f), f.bells], [[c.to], [news(c.frame)], []]);
    assertEquals(["changed" in reply.body, "seen_seq" in reply.body, "news" in reply.body], [false, false, false]);
    assertEquals((await run(true, quiet, c)).reply.status, 200);
    assertEquals([quiet.asked, newsOf(quiet), quiet.bells], [[], [], []]);
  });

  Deno.test(`#8821 整支進入點 ${kind}：被退、資料庫出錯、後台開關沒開，都不通知`, async () => {
    for (const f of [fake(c, c.refused), fake(c, null, { message: "壞了" })]) {
      await run(true, f, c);
      assertEquals([f.asked, newsOf(f)], [[], []]);
    }
    const on = fake(c, c.changed), off = fake(c, c.changed);
    const a = await run(true, on, c), b = await run(false, off, c);
    assertEquals([b.reply, off.asked, off.pushed], [a.reply, [], []]);
  });

  Deno.test(`#8821 整支進入點 ${kind}：查不到要通知誰、連線送不到，動作照樣成功，記錄只有固定字樣`, async () => {
    const lost = fake(c, c.changed, null, { nodesError: { message: PRIVATE } });
    const down = fake(c, c.changed, null, { internal: () => new Response(PRIVATE, { status: 503 }) });
    const a = await run(true, lost, c), b = await run(true, down, c);
    assertEquals([a.reply.status, b.reply.status, newsOf(lost).length, newsOf(down).length], [200, 200, 0, 1]);
    assertEquals(a.lines.filter((l) => l.startsWith("link")), ["link_push news_failed"]);
    assertEquals(b.lines.filter((l) => l.startsWith("link")), ["link_internal news rejected 503"]);
    assertEquals([...a.lines, ...b.lines].some((l) => l.includes(PRIVATE)), false);
  });
}

Deno.test("#8821 名單門鈴：原本的門鈴照敲，連線也送一份給同一台；名單沒變兩邊都不送", async () => {
  const c = { ...CASES.launchers, body: { agents: [] } };
  const f = fake(c, null, null, { rosterTopics: ["bell-PHONE"], nodes: [{ tenant: TENANT, nodes: ["PHONE"] }] }), quiet = fake(c, null);
  await run(true, f, c);
  await run(true, quiet, c);
  assertEquals(f.bells, [["bell-PHONE", { kind: "roster" }]]);
  assertEquals([f.asked, newsOf(f)], [[{ p_topics: ["bell-PHONE"] }], [{ ...news({ kind: "roster" }), nodes: ["PHONE"] }]]);
  assertEquals([quiet.bells, quiet.asked, quiet.pushed], [[], [], []]);
});

Deno.test("#8821 夥伴自己讀群組（沒有本人簽章）不通知", async () => {
  const c = { ...CASES.room_seen, auth: KEY, rpc: "asn_relay_room_read" };
  const f = fake(c, c.changed);
  assertEquals((await run(true, f, c)).reply.status, 200);
  assertEquals([f.asked, newsOf(f)], [[], []]);
});

Deno.test("#8821 一次最多通知兩百台，多的捨去；開了網頁密碼要帶過去", async () => {
  const sent: string[][] = [];
  const asked: unknown[] = [];
  const many = Array.from({ length: LINK_NEWS_NODES_MAX + 5 }, (_, i) => `n${i}`);
  const env = (k: string) => ({ [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://x.test", ASN_WEB_PIN: "1" })[k];
  await pushNews({
    rpc: (_fn, args) => { asked.push(args); return Promise.resolve({ data: [{ tenant: TENANT, nodes: many }], error: null }); },
    link: { env, now: Date.now, fetch: (_u, init) => { sent.push(JSON.parse(String(init.body)).nodes); return Promise.resolve(Response.json({ delivered: 1 })); } },
  }, { from: "PC1" }, { kind: "launchers" });
  assertEquals([sent.length, sent[0].length, sent[0][0]], [1, LINK_NEWS_NODES_MAX, "n0"]);
  assertEquals(asked, [{ p_from: "PC1", p_pin: true }]);
});

Deno.test("#8821 換機取代：舊的那台移出設備順序，通知本人每一端新的版次；之前換過、換不成都不通知", async () => {
  const c = { ...CASES.device_prefs, action: "device_replace", auth: SIGNED, body: { new: "PC1", old: "PC0" }, rpc: "asn_device_replace" };
  const world = (answer: unknown) => {
    const f = fake(c, answer);
    const { rpc } = f.deps;
    f.deps.rpc = (fn, args) => fn === "asn_account_device_prefs" ? Promise.resolve({ data: { prefs: { ...PREFS, rev: 8 } }, error: null }) : rpc(fn, args);
    return f;
  };
  const done = world({ ok: true }), again = world({ ok: true, already: true }), no = world({ error: "not_found" });
  assertEquals((await run(true, done, c)).reply.status, 200);
  await run(true, again, c);
  await run(true, no, c);
  assertEquals([done.asked, newsOf(done)], [[{ p_user: USER }], [news({ kind: "device_prefs", rev: 8 })]]);
  assertEquals([again.asked, newsOf(again), no.asked, newsOf(no)], [[], [], [], []]);
});

Deno.test("#8821 查通知對象時資料庫呼叫丟例外：不往外丟，主動作不受影響，也不送；記錄只有固定字樣", async () => {
  const env = (k: string) => ({ [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://x.test" })[k];
  const sent: unknown[] = [];
  const deps = {
    rpc: () => Promise.reject(new Error(PRIVATE)),
    link: { env, now: Date.now, fetch: (_u: string, init: RequestInit) => { sent.push(init.body); return Promise.resolve(Response.json({ delivered: 1 })); } },
  };
  const lines: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { lines.push(a); };
  const ends: string[] = [];
  try {
    for (const push of [() => pushNews(deps, { from: "PC1" }, { kind: "launchers" }), () => pushPrefsAgain(deps, USER)]) {
      ends.push(await push().then(() => "done", (e) => String(e)));
    }
  } finally {
    console.warn = warn;
  }
  assertEquals(ends, ["done", "done"]);
  assertEquals(lines, [["link_push news_failed"], ["link_push prefs_failed"]]);
  assertEquals(sent, []);
});
