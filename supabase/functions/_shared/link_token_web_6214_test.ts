import { assert, assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { handleLinkToken, LINK_SECRET_ENV, LINK_WEB_ENV, LINK_WEB_UPLINK_ENV, webLinkCaps } from "./link_token.ts";
import { LINK_UPLINK_SECRET_ENV } from "./link_uplink.ts";
import { gateWebRequest, WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, type WebDeps, type WebRequestInfo } from "./web_session.ts";

const WEB = "https://web.example.test";
const USER = "99999999-9999-4999-8999-999999999999";
const SID = "11111111-1111-4111-8111-111111111111";
const NODE = { id: "w1", bell_topic: "relay-bell-w1", role: "member", tenant_id: "t-1" };
const INNER = { [LINK_INTERNAL_SECRET_ENV]: "i".repeat(40), [LINK_INTERNAL_URL_ENV]: "https://relay.example.test/link/internal" };
const ON = { [LINK_SECRET_ENV]: "k".repeat(40), [LINK_WEB_ENV]: "1", ...INNER };
const envOf = (m: Record<string, string>) => (k: string) => m[k];

const accountRpc = (data: unknown, error: unknown = null) => (_fn: string, _args: Record<string, unknown>) => Promise.resolve({ data, error });

async function ask(o: { env?: Record<string, string>; touch?: unknown; sid?: string | null; verified?: boolean; info?: Partial<WebRequestInfo>; take?: boolean; account?: unknown } = {}) {
  const deps: WebDeps = {
    verifyJwt: () => Promise.resolve(o.verified === false ? null : { id: USER, email: "a@example.test", sessionId: o.sid === undefined ? SID : o.sid } as never),
    rpc: () => Promise.resolve({ data: o.touch ?? { node: NODE }, error: null }),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    origins: [WEB],
  };
  const gate = await gateWebRequest(deps, { action: "link_token", origin: WEB, hasKey: false, device: "d".repeat(32), userHeader: "Bearer a.b.c-token-with-enough-length-0123456789", userAgent: null, ...o.info });
  if (gate.kind !== "web") return { status: gate.kind === "reply" ? gate.status : 0, body: gate.kind === "reply" ? gate.body : {} };
  const res = await handleLinkToken({ env: envOf(o.env ?? ON), now: () => 1_800_000_000_000, limiter: { take: () => o.take ?? true }, rpc: accountRpc("account" in o ? o.account : true) }, gate.me, true);
  return { status: res.status, body: await res.json() };
}
const claims = (token: string) => JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));

Deno.test("#6214 網頁領連線憑證：旗標開才發，帳號與節點只取自這筆網頁登入查到的節點", async () => {
  const ok = await ask();
  assertEquals(ok.status, 200);
  const c = claims(String(ok.body.token));
  assertEquals([c.asn_scope, c.asn_tenant, c.asn_node, c.exp - c.iat], ["link", "t-1", "w1", 90]);
  const other = await ask({ touch: { node: { ...NODE, id: "w2", tenant_id: "t-2" } } });
  const d = claims(String(other.body.token));
  assertEquals([d.asn_tenant, d.asn_node], ["t-2", "w2"]);
});

Deno.test("#6214 網頁旗標沒開、值不是 1：403；沒設機密：404；都沒有憑證", async () => {
  for (const flag of [undefined, "", "0", "true", "1 "]) {
    const env: Record<string, string> = { ...INNER, [LINK_SECRET_ENV]: ON[LINK_SECRET_ENV] };
    if (flag !== undefined) env[LINK_WEB_ENV] = flag;
    const r = await ask({ env });
    assertEquals([r.status, r.body], [403, { error: "web_forbidden" }], String(flag));
  }
  assertEquals(await ask({ env: { ...INNER, [LINK_WEB_ENV]: "1" } }), { status: 404, body: { error: "not_found" } });
});

Deno.test("#6214 登出、憑證無效、沒有 session、來源不是網頁、夾帶節點金鑰、沒有帳號、太頻繁：都領不到", async () => {
  const rows: [string, number, Parameters<typeof ask>[0]][] = [
    ["登出或閒置", 401, { touch: { error: "signed_out" } }],
    ["憑證無效", 401, { verified: false }],
    ["沒有 session", 401, { sid: null }],
    ["沒帶登入憑證", 401, { info: { userHeader: null } }],
    ["來源不是網頁", 403, { info: { origin: "https://evil.example.test" } }],
    ["沒有來源", 403, { info: { origin: null } }],
    ["夾帶節點金鑰", 403, { info: { hasKey: true } }],
    ["帳號停用", 403, { touch: { error: "tenant_inactive" } }],
    ["節點沒有帳號", 403, { touch: { node: { ...NODE, tenant_id: null } } }],
    ["太頻繁", 429, { take: false }],
  ];
  for (const [name, status, o] of rows) {
    const r = await ask(o);
    assertEquals([r.status, "token" in r.body], [status, false], name);
  }
});

Deno.test("#6214 whoami 只在旗標開、而且是網頁節點時多帶 web_link；其餘回應一個字都不變", async () => {
  assertEquals(await webLinkCaps({ env: envOf(ON), rpc: accountRpc(true) }, "w1", true), { web_link: true });
  assertEquals(await webLinkCaps({ env: envOf(ON), rpc: accountRpc(true) }, "w1", false), {});
  assertEquals(await webLinkCaps({ env: envOf({ ...INNER, [LINK_WEB_ENV]: "1" }), rpc: accountRpc(true) }, "w1", true), {});
  assertEquals(await webLinkCaps({ env: envOf({ ...INNER, [LINK_SECRET_ENV]: "k" }), rpc: accountRpc(true) }, "w1", true), {});
  for (const gone of [LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV]) assertEquals(await webLinkCaps({ env: envOf({ ...ON, [gone]: "" }), rpc: accountRpc(true) }, "w1", true), {}, gone);
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url));
  const who = src.slice(src.indexOf('action === "whoami"'), src.indexOf('action === "account_flags"'));
  assert(who.includes("...await webLinkCaps({ env: (k) => Deno.env.get(k), rpc: whoRpc }, me.id, web !== null)"));
});

Deno.test("#6205 whoami 說網頁可以走上行：連線、上行機密、上行旗標、帳號旗標都開，而且是網頁節點才帶 web_uplink", async () => {
  const all = { ...ON, [LINK_UPLINK_SECRET_ENV]: "u".repeat(40), [LINK_WEB_UPLINK_ENV]: "1" };
  assertEquals(await webLinkCaps({ env: envOf(all), rpc: accountRpc(true) }, "w1", true), { web_link: true, web_uplink: true });
  assertEquals(await webLinkCaps({ env: envOf(all), rpc: accountRpc(false) }, "w1", true), {});
  assertEquals(await webLinkCaps({ env: envOf(all), rpc: accountRpc(true) }, "w1", false), {});
  for (const flag of ["", "0", "true"]) assertEquals(await webLinkCaps({ env: envOf({ ...all, [LINK_WEB_UPLINK_ENV]: flag }), rpc: accountRpc(true) }, "w1", true), { web_link: true }, flag);
  assertEquals(await webLinkCaps({ env: envOf({ ...all, [LINK_UPLINK_SECRET_ENV]: "" }), rpc: accountRpc(true) }, "w1", true), { web_link: true });
  assertEquals(await webLinkCaps({ env: envOf({ ...all, [LINK_WEB_ENV]: "0" }), rpc: accountRpc(true) }, "w1", true), {});
});

Deno.test("#6216 帳號旗標：這個帳號沒開、查不到、查詢出錯都當沒開，whoami 不帶、憑證不發；後台旗標沒開時連查都不查", async () => {
  for (const off of [false, null, undefined, "true"]) {
    assertEquals(await webLinkCaps({ env: envOf(ON), rpc: accountRpc(off) }, "w1", true), {}, String(off));
    assertEquals((await ask({ account: off })).status, 403, String(off));
  }
  assertEquals(await webLinkCaps({ env: envOf(ON), rpc: accountRpc(true, { message: "x" }) }, "w1", true), {});
  const asked: unknown[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => { asked.push([fn, args]); return Promise.resolve({ data: true, error: null }); };
  await webLinkCaps({ env: envOf({}), rpc }, "w1", true);
  await webLinkCaps({ env: envOf(ON), rpc }, "w1", false);
  assertEquals(asked, []);
  await webLinkCaps({ env: envOf(ON), rpc }, "w1", true);
  assertEquals(asked, [["asn_relay_link_account", { p_node: "w1" }]]);
});

Deno.test("#6214 只放行 link_token：忙閒憑證、節點金鑰與其他發憑證的動作照舊不放", () => {
  assert(WEB_ALLOWED_ACTIONS.has("link_token") && WEB_ACTION_LEVELS.B.includes("link_token"));
  for (const a of ["presence_token", "node_create", "node_claim", "node_rotate_key", "cloud_node_create", "register", "reissue"]) assert(!WEB_ALLOWED_ACTIONS.has(a), a);
});
