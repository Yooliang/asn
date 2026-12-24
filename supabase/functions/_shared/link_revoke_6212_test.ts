import { assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import type { EntryFake } from "./relay_entry_testkit.ts";

const ORIGIN = "https://web.test.example";
const originsBefore = Deno.env.get("ASN_WEB_ORIGINS");
Deno.env.set("ASN_WEB_ORIGINS", ORIGIN);
const { relayCall } = await import("./relay_entry_testkit.ts");
if (originsBefore === undefined) Deno.env.delete("ASN_WEB_ORIGINS");
else Deno.env.set("ASN_WEB_ORIGINS", originsBefore);

const USER = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-8222-222222222222";
const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const WHO = { tenant: TENANT, node: "PC1" };
const PATH = "/link/internal";

const b64u = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims: Record<string, unknown>) => `${b64u({ alg: "HS256" })}.${b64u({ sub: USER, ...claims })}.sig`;
const APP = { "x-relay-key": "test-node-key", "x-asn-user": `Bearer ${jwt({})}`, authorization: `Bearer ${jwt({})}` };
const WEB = { origin: ORIGIN, "x-asn-web": "device-0123456789abcdef0123456789abcdef", "x-asn-user": `Bearer ${jwt({ session_id: SID })}` };

type Handlers = Record<string, unknown>;
const OK: Handlers = {
  asn_relay_web_touch: { node: { id: "web1", bell_topic: "b", role: "member", tenant_id: TENANT }, created: false },
  asn_relay_web_logout_one: { count: 1, bell_topics: ["bell"] },
  asn_relay_web_logout_all: { count: 2, bell_topics: ["bell"] },
  asn_relay_device_web_logout: { count: 1, bell_topics: ["bell"] },
  asn_relay_redeem_reissue: { id: "OLD1", bell_topic: "b" },
  asn_relay_node_rotate_key: { ok: true },
  asn_relay_leave: null,
  asn_device_replace: { ok: true },
  asn_cloud_node_revoke: { ok: true },
  asn_node_create: { id: "OLD2", bell_topic: "b", rotated: true },
  asn_relay_node_tenant: TENANT,
  asn_relay_link_take: null,
};

function fake(handlers: Handlers, answer: () => Response | Promise<Response> = () => Response.json({ ok: true, closed: 1 })) {
  const rpcs: string[] = [];
  const order: string[] = [];
  const revoked: { tenant: unknown; node: unknown }[] = [];
  const deps: EntryFake = {
    settle: true,
    rpc: (fn) => {
      rpcs.push(fn);
      return Promise.resolve(fn in handlers ? { data: handlers[fn], error: null } : { data: null, error: { message: "no handler" } });
    },
    ring: () => { order.push("ring"); return Promise.resolve(); },
    other: async (path, req) => {
      if (path === "/auth/v1/user") return Response.json({ id: USER, email: "a@example.com", user_metadata: {} });
      if (path !== PATH) return null;
      const claims = JSON.parse(atob(req.headers.get("authorization")!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      const body = await req.json();
      assertEquals([body.v, body.op], [1, "revoke"]);
      order.push("revoke");
      revoked.push({ tenant: claims.asn_tenant, node: body.node });
      return await answer();
    },
  };
  return { deps, rpcs, revoked, order };
}

async function withLink<T>(on: boolean, fn: () => Promise<T>): Promise<{ value: T; warned: string[] }> {
  const vars = { [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://relay.test" + PATH };
  const warned: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(" ")); };
  for (const [k, v] of Object.entries(vars)) on ? Deno.env.set(k, v) : Deno.env.delete(k);
  try {
    return { value: await fn(), warned };
  } finally {
    console.warn = realWarn;
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  }
}

type Case = [action: string, auth: Record<string, string>, body: unknown, node: string | undefined, rpc: string, failed: unknown];
const CASES: Record<string, Case> = {
  "網頁登出這台": ["web_logout", WEB, {}, "web1", "asn_relay_web_logout_one", { error: "not_found" }],
  "網頁登出指定一筆": ["web_logout_node", WEB, { node: "web2" }, "web2", "asn_relay_web_logout_one", { error: "not_found" }],
  "設備頁登出一筆網頁": ["device_web_logout", APP, { node: "web3" }, "web3", "asn_relay_device_web_logout", { error: "not_owner" }],
  "網頁全部登出": ["web_logout_all", WEB, {}, undefined, "asn_relay_web_logout_all", { error: "x" }],
  "設備頁全部登出": ["device_web_logout_all", APP, { node: "web3" }, undefined, "asn_relay_device_web_logout", { error: "not_owner" }],
  "金鑰重發兌換": ["register", {}, { id: "OLD1", reissue: "code" }, "OLD1", "asn_relay_redeem_reissue", { error: "invalid_invite" }],
  "設備自己換金鑰": ["node_rotate_key", APP, { new_hash: "a".repeat(64), rotation_id: USER }, "PC1", "asn_relay_node_rotate_key", { error: "rate_limited" }],
  "設備自己離開": ["leave", APP, {}, "PC1", "asn_relay_leave", undefined],
  "新設備取代舊設備": ["device_replace", APP, { new: "PC1", old: "PC0" }, "PC0", "asn_device_replace", { error: "not_candidate" }],
  "移除雲端設備": ["cloud_node_revoke", APP, { node: "CLOUD1" }, "CLOUD1", "asn_cloud_node_revoke", { error: "not_found" }],
  "同一台重新登入換金鑰": ["node_create", APP, { name: "家用機", device_id: "a".repeat(64) }, "OLD2", "asn_node_create", { error: "tenant_inactive" }],
};
const NEW_KEY_EACH_TIME = ["register", "node_create"];

Deno.test("#6212 登出、金鑰重發、設備移除成功後，各自撤銷對的節點（全部登出撤整個帳號），帳號取自後台不取自請求；撤完才敲門鈴", async () => {
  for (const [name, [action, auth, body, node]] of Object.entries(CASES)) {
    const f = fake(OK);
    const sent = { ...(body as Record<string, unknown>), tenant_id: "evil", asn_tenant: "evil" };
    const { value, warned } = await withLink(true, () => relayCall(f.deps, WHO, action, sent, auth));
    assertEquals(value.status, 200, name + JSON.stringify(value.body));
    assertEquals(f.revoked, [{ tenant: TENANT, node }], name);
    assertEquals(warned, [], name);
    if (f.order.includes("ring")) assertEquals(f.order, ["revoke", "ring"], name);
  }
});

Deno.test("#6212 動作本身沒成功就不撤銷", async () => {
  for (const [name, [action, auth, body, , rpc, failed]] of Object.entries(CASES)) {
    const { [rpc]: _, ...rest } = OK;
    const f = fake(failed === undefined ? rest : { ...rest, [rpc]: failed });
    const realError = console.error;
    console.error = () => {};
    try {
      const { value } = await withLink(true, () => relayCall(f.deps, WHO, action, body, auth));
      assertEquals(value.status >= 400, true, name);
    } finally {
      console.error = realError;
    }
    assertEquals(f.revoked, [], name);
  }
});

Deno.test("#6212 第一次登入建立的新設備沒有舊連線，不撤銷", async () => {
  const [action, auth, body] = CASES["同一台重新登入換金鑰"];
  const f = fake({ ...OK, asn_node_create: { id: "NEW1", bell_topic: "b", rotated: false } });
  const { value } = await withLink(true, () => relayCall(f.deps, WHO, action, body, auth));
  assertEquals([value.status, f.revoked], [200, []]);
});

Deno.test("#6212 沒設機密或網址：回應一樣、不連常駐層、也不多查資料庫", async () => {
  for (const [name, [action, auth, body]] of Object.entries(CASES)) {
    const on = fake(OK), off = fake(OK);
    const a = await withLink(true, () => relayCall(on.deps, WHO, action, body, auth));
    const b = await withLink(false, () => relayCall(off.deps, WHO, action, body, auth));
    if (!NEW_KEY_EACH_TIME.includes(action)) assertEquals(b.value.body, a.value.body, name);
    assertEquals([b.value.status, off.revoked, b.warned], [200, [], []], name);
    assertEquals(off.rpcs.includes("asn_relay_node_tenant"), false, name);
    const own = (rpcs: string[]) => rpcs.filter((fn) => fn !== "asn_relay_node_tenant" && fn !== "asn_relay_link_take");
    assertEquals(own(on.rpcs), own(off.rpcs), name);
  }
});

Deno.test("#6212 常駐層連不上、拒絕，或查不到帳號：主動作照樣成功，只留固定詞彙的記錄", async () => {
  const bad: [() => Response | Promise<Response>, string][] = [
    [() => Promise.reject(new TypeError("boom")), "link_internal revoke unreachable"],
    [() => new Response("no", { status: 401 }), "link_internal revoke rejected 401"],
  ];
  for (const [answer, line] of bad) {
    for (const [name, [action, auth, body]] of Object.entries(CASES)) {
      const f = fake(OK, answer);
      const { value, warned } = await withLink(true, () => relayCall(f.deps, WHO, action, body, auth));
      assertEquals([value.status, warned], [200, [line]], name);
    }
  }
  const { asn_relay_node_tenant: _, ...old } = OK;
  for (const name of ["金鑰重發兌換", "移除雲端設備"]) {
    const [action, auth, body] = CASES[name];
    const f = fake(old);
    const { value, warned } = await withLink(true, () => relayCall(f.deps, WHO, action, body, auth));
    assertEquals([value.status, f.revoked, warned], [200, [], ["link_internal revoke no_tenant"]], name);
  }
});
