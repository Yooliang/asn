import { assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { LINK_COMMANDS, linkCommandOf } from "./link_push.ts";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const ID = "33333333-3333-4333-8333-333333333333";
const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const TARGET = "asn_relay_link_cmd_target";
const WHO = { tenant: TENANT, node: "PHONE" };
const PATH = "/link/internal";
const PUB = "p".repeat(43);
const HASH = "a".repeat(64);
const PRIVATE = "只有領取的那台能看-7c1";

const b64u = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const KEY = { "x-relay-key": "test-node-key" };
const SIGNED = { ...KEY, "x-asn-user": `Bearer ${b64u({ alg: "HS256" })}.${b64u({ sub: USER })}.sig` };

type Case = { action: string; body: Record<string, unknown>; rpc: string; answer: Record<string, unknown>; bell: Record<string, unknown>; needsSign: boolean };
const VIEW = { id: ID, to_node: "PC1", window_name: PRIVATE.slice(0, 5), d_eph_pub: PUB, d_sig: "s".repeat(86), expires_at: "2099-01-01T00:00:00Z" };
const CASES: Record<string, Case> = {
  perm_req: { action: "perm_req_decide", body: { id: ID, choice_n: 1, hash: HASH }, rpc: "asn_relay_perm_req_decide", answer: { ok: true, status: "decided", bell_topic: "bell-PC1" }, bell: { kind: "perm_req" }, needsSign: true },
  term_req: { action: "term_req_decide", body: { id: ID, decision: "approve", hash: HASH }, rpc: "asn_relay_term_req_decide", answer: { ok: true, status: "approved", bell_topic: "bell-PC1" }, bell: { kind: "term_req" }, needsSign: true },
  secret_req: { action: "secret_request", body: { pub: PUB, program: "git", purpose: PRIVATE }, rpc: "asn_relay_secret_request", answer: { id: ID, expires_at: "2099-01-01T00:00:00Z", seconds_left: 60, bell_topics: ["bell-PC1"] }, bell: {}, needsSign: false },
  acct_switch: { action: "acct_switch", body: { node: "PC1", vendor: "claude", email: "b@x.test" }, rpc: "asn_relay_acct_switch", answer: { id: ID, bell_topic: "bell-PC1" }, bell: {}, needsSign: false },
  view_req: { action: "term_view_start", body: VIEW, rpc: "asn_relay_term_view_start", answer: { id: ID, topic: "t", to_pub: PUB, bell_topic: "bell-PC1" }, bell: {}, needsSign: true },
  screen_read: { action: "screen_read_ask", body: { hash: HASH, screen: { text: "x", options: [{ n: 1, label: "Yes" }], lang: "en" } }, rpc: "asn_relay_screen_read_ask", answer: { ok: true, id: ID, bell_topic: "bell-PC1" }, bell: { kind: "screen_read" }, needsSign: false },
  fp_show: { action: "fp_show_request", body: { node: "PC1" }, rpc: "asn_relay_fp_show_request", answer: { id: ID, bell_topic: "bell-PC1" }, bell: { kind: "fp_show" }, needsSign: true },
  partner_op: { action: "partner_op", body: { node: "PC1", name: PRIVATE.slice(0, 5), op: "close" }, rpc: "asn_relay_partner_op", answer: { id: ID, bell_topic: "bell-PC1" }, bell: {}, needsSign: true },
  launch: { action: "launch", body: { node: "PC1", profile: "claude", name: "新夥伴", cwd: "D:/x", first_message: PRIVATE }, rpc: "asn_relay_launch", answer: { id: ID, bell_topic: "bell-PC1" }, bell: {}, needsSign: false },
};

function fake(c: Case, answer: Record<string, unknown>, target: unknown = { node: "PC1", tenant: TENANT }, internal: () => Response = () => Response.json({ ok: true, delivered: 1 })) {
  const rpcs: string[] = [];
  const asked: unknown[] = [];
  const bells: unknown[] = [];
  const pushed: unknown[] = [];
  const deps: EntryFake = {
    rpc: (fn, args) => {
      rpcs.push(fn);
      if (fn === TARGET) asked.push(args);
      return Promise.resolve({ data: fn === c.rpc ? answer : fn === TARGET ? target : null, error: null });
    },
    ring: (topic, payload) => { bells.push([topic, payload]); return Promise.resolve(); },
    other: async (path, req) => {
      if (path === "/auth/v1/user") return Response.json({ id: USER, email: "a@example.com", user_metadata: {} });
      if (path !== PATH) return null;
      pushed.push(await req.json());
      return internal();
    },
  };
  return { deps, rpcs, asked, bells, pushed };
}

type Host = { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } };

async function run(on: boolean, f: ReturnType<typeof fake>, c: Case, auth = SIGNED as Record<string, string>) {
  const vars = { [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://relay.test" + PATH };
  const real = { warn: console.warn, error: console.error };
  const lines: string[] = [];
  console.warn = console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  for (const [k, v] of Object.entries(vars)) on ? Deno.env.set(k, v) : Deno.env.delete(k);
  const jobs: Promise<unknown>[] = [];
  (globalThis as Host).EdgeRuntime = { waitUntil: (p) => { jobs.push(p); } };
  try {
    const reply = await relayCall({ ...f.deps, settle: () => Promise.all(jobs) }, WHO, c.action, c.body, auth);
    return { reply, lines };
  } finally {
    delete (globalThis as Host).EdgeRuntime;
    Object.assign(console, real);
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  }
}

const frame = (kind: string) => ({ v: 1, op: "push", nodes: ["PC1"], frame: { v: 1, t: "cmd", kind } });

for (const [kind, c] of Object.entries(CASES)) {
  Deno.test({
    name: `#6222 #6223 #6224 整支進入點 ${kind}：成功才推，框裡只有種類沒有內容；門鈴原樣照敲`,
    fn: async () => {
      const f = fake(c, c.answer);
      const { reply } = await run(true, f, c);
      assertEquals(reply.status, 200, JSON.stringify(reply.body));
      assertEquals(f.bells, [["bell-PC1", c.bell]]);
      assertEquals(f.asked, [{ p_topic: "bell-PC1" }]);
      assertEquals(f.pushed, [frame(kind)]);
    },
  });
}

Deno.test({
  name: "#6222 #6223 #6224 沒過授權：缺本人簽章或資料庫不准，門鈴與連線兩條路徑都不叫醒",
  fn: async () => {
    for (const [kind, c] of Object.entries(CASES)) {
      const refused = fake(c, { error: "forbidden", bell_topic: "bell-PC1", bell_topics: ["bell-PC1"] });
      const r = await run(true, refused, c);
      assertEquals([r.reply.status >= 400, refused.bells, refused.asked, refused.pushed], [true, [], [], []], kind);
      if (!c.needsSign) continue;
      const unsigned = fake(c, c.answer);
      const u = await run(true, unsigned, c, KEY);
      assertEquals([u.reply.status >= 400, unsigned.bells, unsigned.asked, unsigned.pushed], [true, [], [], []], kind);
    }
  },
});

Deno.test({
  name: "#6222 #6223 #6224 旗標：後台開關沒開不多查不推，回應與門鈴一樣；帳號沒開或目標是網頁時只多一次查詢、不推",
  fn: async () => {
    for (const [kind, c] of Object.entries(CASES)) {
      const on = fake(c, c.answer), off = fake(c, c.answer), closed = fake(c, c.answer, null);
      const a = await run(true, on, c), b = await run(false, off, c), n = await run(true, closed, c);
      assertEquals([b.reply, b.lines, n.reply], [a.reply, [], a.reply], kind);
      assertEquals([off.bells, off.asked, off.pushed], [on.bells, [], []], kind);
      assertEquals(off.rpcs, on.rpcs.filter((fn) => !fn.startsWith("asn_relay_link_")), kind);
      assertEquals([closed.bells, closed.asked.length, closed.pushed], [on.bells, 1, []], kind);
    }
  },
});

Deno.test({
  name: "#6187 取消開新夥伴也從連線通知那一台；還沒有東西要取消就不敲",
  fn: async () => {
    const cancel: Case = { action: "launch_cancel", body: { id: ID }, rpc: "asn_relay_launch_cancel", answer: { ok: true, cancel_status: "pending", bell_topic: "bell-PC1" }, bell: {}, needsSign: false };
    const f = fake(cancel, cancel.answer), done = fake(cancel, { ...cancel.answer, cancel_status: "closed" });
    await run(true, f, cancel);
    await run(true, done, cancel);
    assertEquals([f.bells, f.pushed, done.bells, done.pushed], [[["bell-PC1", {}]], [frame("launch")], [], []]);
  },
});

Deno.test({
  name: "#6222 #6223 #6224 常駐層送不到：動作照樣成功、門鈴照敲，記錄只有固定字樣",
  fn: async () => {
    for (const [kind, c] of Object.entries(CASES)) {
      const f = fake(c, c.answer, undefined, () => new Response(PRIVATE, { status: 503 }));
      const { reply, lines } = await run(true, f, c);
      assertEquals([reply.status, f.bells.length], [200, 1], kind);
      assertEquals(lines.filter((l) => l.includes("link")), ["link_internal push rejected 503"], kind);
      assertEquals(lines.some((l) => l.includes(PRIVATE)), false, kind);
    }
  },
});

Deno.test("#6222 #6223 #6224 哪些門鈴算指令：只有這八種；回報類（帶節點）與其他種類都不算", () => {
  assertEquals([...LINK_COMMANDS].sort(), Object.keys(CASES).sort());
  for (const kind of LINK_COMMANDS) {
    assertEquals(linkCommandOf({}, { cmd: kind }), kind);
    assertEquals(linkCommandOf({ kind, node: "PC1" }), undefined, kind);
  }
  for (const payload of [{}, { kind: "mail" }, { kind: "roster" }, { kind: "room" }, { kind: "echo", node: "PC1" }]) assertEquals(linkCommandOf(payload), undefined);
  assertEquals(linkCommandOf({ kind: "mail" }, { mail: ID }), undefined);
});
