import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";
import { PRESENCE_SECRET_ENV } from "./presence_token.ts";

const TEST_SECRET = "test-only-secret-" + "k".repeat(32);
const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";

function fake() {
  const calls: string[] = [];
  const deps: EntryFake = {
    rpc: (fn) => { calls.push(fn); return Promise.resolve(fn === "asn_relay_key_state" ? { data: "unknown", error: null } : { data: null, error: { message: "no handler" } }); },
    ring: () => Promise.resolve(),
  };
  return { deps, calls };
}

async function withSecret<T>(secret: string | null, fn: () => Promise<T>): Promise<T> {
  const before = Deno.env.get(PRESENCE_SECRET_ENV);
  if (secret === null) Deno.env.delete(PRESENCE_SECRET_ENV);
  else Deno.env.set(PRESENCE_SECRET_ENV, secret);
  try {
    return await fn();
  } finally {
    if (before === undefined) Deno.env.delete(PRESENCE_SECRET_ENV);
    else Deno.env.set(PRESENCE_SECRET_ENV, before);
  }
}

const b64uText = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

async function hmacB64u(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

Deno.test("presence_token：沒設秘密回 404（連沒帶金鑰也是 404，不是 401），不打任何資料庫", async () => {
  const f = fake();
  await withSecret(null, async () => {
    const withKey = await relayCall(f.deps, { tenant: TENANT, node: "NODEA1" }, "presence_token", {});
    assertEquals([withKey.status, withKey.body], [404, { error: "not_found" }]);
    const noKey = await relayCall(f.deps, null, "presence_token", {}, {});
    assertEquals(noKey.status, 404);
  });
  assertEquals(f.calls, []);
});

Deno.test("presence_token：設了秘密，沒金鑰或金鑰不對一律 401", async () => {
  const f = fake();
  await withSecret(TEST_SECRET, async () => {
    assertEquals((await relayCall(f.deps, null, "presence_token", {}, {})).status, 401);
    assertEquals((await relayCall(f.deps, null, "presence_token", {})).status, 401);
  });
});

Deno.test("presence_token：憑證的帳號與設備取自金鑰查到的節點，請求內文帶別的身分也無效；簽章可驗、三十分鐘有效", async () => {
  const f = fake();
  await withSecret(TEST_SECRET, async () => {
    const fakeBody = { tenant_id: "evil-tenant", asn_tenant: "evil-tenant", node: "EVIL", asn_node: "EVIL", sub: "EVIL", id: "EVIL", role: "service_role" };
    const r = await relayCall(f.deps, { tenant: TENANT, node: "NODEA1" }, "presence_token", fakeBody);
    assertEquals(r.status, 200);
    assertEquals(r.body.expires_in, 1800);
    assertEquals(r.body.topic, `asn-pres-${TENANT}`);
    const [h, b, s] = (r.body.token as string).split(".");
    assertEquals(JSON.parse(b64uText(h)), { alg: "HS256", typ: "JWT" });
    const c = JSON.parse(b64uText(b));
    assertEquals([c.role, c.sub, c.asn_tenant, c.asn_node, c.asn_scope], ["authenticated", "NODEA1", TENANT, "NODEA1", "presence"]);
    assertEquals(c.exp - c.iat, 1800);
    assert(!("nbf" in c));
    assertEquals(s, await hmacB64u(TEST_SECRET, `${h}.${b}`));
    assertNotEquals(s, await hmacB64u(TEST_SECRET + "x", `${h}.${b}`));
    assert(!JSON.stringify(c).includes("EVIL") && !JSON.stringify(c).includes("evil"));
  });
});

Deno.test("presence_token：不同節點得到不同的 sub", async () => {
  const f = fake();
  await withSecret(TEST_SECRET, async () => {
    const a = await relayCall(f.deps, { tenant: TENANT, node: "NODEB1" }, "presence_token", {});
    const b = await relayCall(f.deps, { tenant: TENANT, node: "NODEB2" }, "presence_token", {});
    const sub = (t: string) => JSON.parse(b64uText(t.split(".")[1])).sub;
    assertNotEquals(sub(a.body.token), sub(b.body.token));
  });
});

Deno.test("presence_token：每節點每分鐘 6 次，第 7 次回 429", async () => {
  const f = fake();
  await withSecret(TEST_SECRET, async () => {
    for (let i = 0; i < 6; i++) assertEquals((await relayCall(f.deps, { tenant: TENANT, node: "NODEC1" }, "presence_token", {})).status, 200);
    const r = await relayCall(f.deps, { tenant: TENANT, node: "NODEC1" }, "presence_token", {});
    assertEquals([r.status, r.body], [429, { error: "rate_limited" }]);
    assertEquals((await relayCall(f.deps, { tenant: TENANT, node: "NODEC2" }, "presence_token", {})).status, 200, "別的節點不受影響");
  });
});

Deno.test("presence_token：節點沒有帳號回 403", async () => {
  const f = fake();
  await withSecret(TEST_SECRET, async () => {
    const r = await relayCall(f.deps, { tenant: null as unknown as string, node: "NODED1" }, "presence_token", {});
    assertEquals(r.status, 403);
  });
});
