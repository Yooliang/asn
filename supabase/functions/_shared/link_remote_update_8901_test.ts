import { assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const PATH = "/link/internal";
const NODES = "asn_relay_link_news_nodes";
const b64u = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const LOGIN = { authorization: `Bearer ${b64u({ alg: "HS256" })}.${b64u({ sub: USER })}.sig` };
const NEWS = { v: 1, op: "news", nodes: ["PC2", "PHONE"], frame: { v: 1, t: "bell", kind: "remote_update" } };

const WRITES = {
  node_update_request: { rpc: "asn_update_request", body: { node: "PC1" }, headers: {}, ok: { ok: true, already: false, state: "pending" }, same: { ok: true, already: true, state: "pending" } },
  node_claim: { rpc: "asn_node_claim", body: {}, headers: { "x-relay-key": "test-node-key" }, ok: { ok: true, already: false, node: "PC1" }, same: { ok: true, already: true, node: "PC1" } },
  node_create: { rpc: "asn_node_create", body: { name: "桌機", machine: "桌機", device_id: "d".repeat(20) }, headers: {}, ok: { id: "PC1", bell_topic: "t" }, same: { id: "PC1", bell_topic: "t", rotated: true } },
};

type Setup = { on?: boolean; answer: unknown; error?: unknown; reach?: unknown; reachError?: unknown };

async function call(action: string, rpc: string, body: Record<string, unknown>, headers: Record<string, string>, s: Setup) {
  const pushed: Record<string, unknown>[] = [], asked: unknown[] = [];
  const fake: EntryFake = {
    rpc: (fn, args) => {
      if (fn === NODES) {
        asked.push(args);
        return Promise.resolve({ data: s.reach ?? [{ tenant: TENANT, nodes: ["PC2", "PHONE"] }], error: s.reachError ?? null });
      }
      return Promise.resolve({ data: fn === rpc ? s.answer : null, error: fn === rpc ? s.error ?? null : null });
    },
    ring: () => Promise.resolve(),
    other: async (path, req) => {
      if (path === "/auth/v1/user") return Response.json({ id: USER, email: "a@example.com", user_metadata: {} });
      if (path !== PATH) return null;
      pushed.push(await req.json());
      return Response.json({ ok: true, delivered: 1 });
    },
    settle: true,
  };
  const vars = { [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://relay.test" + PATH };
  const real = { warn: console.warn, error: console.error };
  console.warn = console.error = () => {};
  for (const [k, v] of Object.entries(vars)) s.on === false ? Deno.env.delete(k) : Deno.env.set(k, v);
  try {
    const reply = await relayCall(fake, null, action, body, { ...LOGIN, ...headers });
    return { reply, asked, news: pushed.filter((p) => p.op === "news") };
  } finally {
    Object.assign(console, real);
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  }
}

for (const [action, w] of Object.entries(WRITES)) {
  Deno.test(`#8901 整支進入點 ${action}：成功就告訴本人的其他設備一次；沒多出東西、被退、出錯、開關沒開都不通知`, async () => {
    const go = (s: Setup) => call(action, w.rpc, w.body, w.headers, s);
    const done = await go({ answer: w.ok });
    assertEquals([done.reply.status, done.asked, done.news], [200, [{ p_user: USER }], [NEWS]]);
    assertEquals("news" in done.reply.body, false);
    const quiet = [{ answer: w.same }, { answer: { error: "not_found" } }, { answer: null, error: { message: "壞了" } }, { answer: w.ok, on: false }];
    for (const s of quiet) assertEquals((await go(s)).news, [], JSON.stringify(s));
  });
}

Deno.test("#8901 查遠端更新狀態：真的送得到才說會通知；開關沒開、帳號沒開推送、查不到都不說", async () => {
  const go = async (s: Partial<Setup>) => (await call("node_update_status", "asn_update_status", {}, {}, { answer: [{ id: "PC1", update: null }], ...s })).reply;
  const nodes = [{ id: "PC1", update: null }];
  assertEquals((await go({})).body, { nodes, tells: true });
  for (const s of [{ on: false }, { reach: [] }, { reachError: { message: "壞了" } }]) {
    const r = await go(s);
    assertEquals([r.status, r.body], [200, { nodes }], JSON.stringify(s));
  }
});
