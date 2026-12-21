import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { notifyPush } from "./push_ctl.ts";
import { pushMessage } from "./push_fcm.ts";
import { WEB_ALLOWED_ACTIONS } from "./web_session.ts";
import {
  handleWebAllowPhone, handleWebAllowWeb, PHONE_ALLOW_ACCOUNT_COOLDOWN_SECONDS, PHONE_ALLOW_ACCOUNT_FAIL_MAX, PHONE_ALLOW_BROWSER_COOLDOWN_SECONDS,
  PHONE_ALLOW_BROWSER_FAIL_MAX, PHONE_ALLOW_C_LEVEL_SECONDS, PHONE_ALLOW_KINDS, PHONE_ALLOW_PENDING_MAX, PHONE_ALLOW_TTL_SECONDS, signMessage,
  type SignFields, verifyEd25519, WEB_ALLOW_ACTIONS, WEB_ALLOW_PHONE_ACTIONS, WEB_ALLOW_WEB_ACTIONS, type WebAllowDeps,
} from "./web_allow.ts";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "99999999-9999-4999-8999-999999999999";
const SESSION = "11111111-1111-4111-8111-111111111111";
const HASH = "e".repeat(64);
const F: SignFields = { id: ID, user_id: USER, web_session_id: SESSION, kind: "type_text", target_hash: HASH, expires_ms: 1_800_000_000_000 };

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));

async function keypair() {
  const k = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)));
  const sign = async (m: string) => b64u(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, k.privateKey, new TextEncoder().encode(m))));
  return { pub, sign };
}

type Call = { fn: string; args: Record<string, unknown> };
function fake(replies: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const rung: { topic: string; payload?: Record<string, unknown> }[] = [];
  const created: string[] = [];
  const deps: WebAllowDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: (replies[fn] ?? {}) as never, error: null });
    },
    ring: (topic, payload) => { rung.push({ topic, payload }); return Promise.resolve(); },
    onCreated: (id) => created.push(id),
  };
  return { deps, calls, rung, created };
}

Deno.test("驗簽格式：RFC 8032 測試向量一的公鑰與簽章（空訊息）驗得過，換一個位元就驗不過", async () => {
  const pub = b64u(hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"));
  const sig = b64u(hex("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"));
  assertEquals(await verifyEd25519(pub, "", sig), true);
  assertEquals(await verifyEd25519(pub, "x", sig), false);
  assertEquals(await verifyEd25519(pub, "", sig.slice(0, -2) + "AA"), false);
  assertEquals(await verifyEd25519(pub.slice(0, 42), "", sig), false);
  assertEquals(await verifyEd25519(pub, "", "!!"), false);
});

Deno.test("簽章訊息：網域前綴與每個欄位、決定都在裡面，任何一欄不同簽章就不同", async () => {
  const m = signMessage(F, "approve");
  assertEquals(m.split("\n"), ["asn-web-allow-v1", ID, USER, SESSION, "type_text", HASH, "1800000000000", "approve"]);
  assertNotEquals(signMessage(F, "deny"), m);
  for (const k of Object.keys(F) as (keyof SignFields)[]) {
    const g = { ...F, [k]: typeof F[k] === "number" ? 1 : "z" } as SignFields;
    assertNotEquals(signMessage(g, "approve"), m, k);
  }
});

function decideReplies(pub: string) {
  return {
    asn_relay_web_allow_sign_fields: { ...F, sign_pub: pub },
    asn_relay_web_allow_decide: { ok: true, status: "allowed", phones: [{ node: "ph1", bell_topic: "bell-ph1" }, { node: "ph2", bell_topic: "bell-ph2" }] },
  };
}

Deno.test("決定：簽對才轉給資料庫；簽錯、拒絕的簽章拿去當允許、換了對象都拒絕，而且不碰決定函式", async () => {
  const k = await keypair();
  const good = fake(decideReplies(k.pub));
  const r = await handleWebAllowPhone(good.deps, { id: "ph1" }, USER, "web_allow_decide", { id: ID, decision: "approve", signature: await k.sign(signMessage(F, "approve")) });
  assertEquals(r.status, 200);
  assertEquals(good.calls.map((c) => c.fn), ["asn_relay_web_allow_sign_fields", "asn_relay_web_allow_decide"]);
  assertEquals(good.calls[1].args.p_sign_pub, k.pub);
  assertEquals(good.rung.map((x) => x.topic), ["bell-ph1", "bell-ph2"]);
  assertEquals(good.rung[0].payload, { kind: "web_allow" });
  const other = await keypair();
  const sigs = [
    await other.sign(signMessage(F, "approve")),
    await k.sign(signMessage(F, "deny")),
    await k.sign(signMessage({ ...F, target_hash: "f".repeat(64) }, "approve")),
    await k.sign(signMessage({ ...F, web_session_id: "22222222-2222-4222-8222-222222222222" }, "approve")),
    await k.sign(signMessage({ ...F, expires_ms: F.expires_ms + 1 }, "approve")),
    await k.sign(signMessage({ ...F, kind: "watch_screen" }, "approve")),
    "x".repeat(86),
  ];
  for (const sig of sigs) {
    const bad = fake(decideReplies(k.pub));
    const x = await handleWebAllowPhone(bad.deps, { id: "ph1" }, USER, "web_allow_decide", { id: ID, decision: "approve", signature: sig });
    assertEquals(x.status, 403);
    assertEquals(x.body.error, "forbidden");
    assertEquals(bad.calls.map((c) => c.fn), ["asn_relay_web_allow_sign_fields"]);
  }
  const denied = fake(decideReplies(k.pub));
  assertEquals((await handleWebAllowPhone(denied.deps, { id: "ph1" }, USER, "web_allow_decide", { id: ID, decision: "deny", signature: await k.sign(signMessage(F, "deny")) })).status, 200);
});

Deno.test("手機動作：沒有本人簽章一律 403，不打資料庫；參數不對 400", async () => {
  for (const action of WEB_ALLOW_PHONE_ACTIONS) {
    const f = fake();
    const r = await handleWebAllowPhone(f.deps, { id: "ph1" }, null, action, { id: ID, decision: "approve", signature: "s" });
    assertEquals(r.status, 403);
    assertEquals(f.calls.length, 0);
  }
  const f = fake();
  for (const body of [{}, { id: "x", decision: "approve", signature: "s" }, { id: ID, decision: "maybe", signature: "s" }, { id: ID, decision: "approve" }]) {
    assertEquals((await handleWebAllowPhone(f.deps, { id: "ph1" }, USER, "web_allow_decide", body)).status, 400);
  }
  assertEquals(f.calls.length, 0);
});

Deno.test("手機動作與網頁動作的名單：手機用的永遠不在網頁放行清單；網頁用的這張也還沒放行", () => {
  assertEquals([...WEB_ALLOW_ACTIONS].sort(), ["web_allow_cancel", "web_allow_create", "web_allow_decide", "web_allow_list", "web_allow_status"]);
  for (const a of WEB_ALLOW_ACTIONS) assert(!WEB_ALLOWED_ACTIONS.has(a), a);
  assertEquals([...WEB_ALLOW_WEB_ACTIONS].sort(), ["web_allow_cancel", "web_allow_create", "web_allow_status"]);
});

Deno.test("網頁發起：只收認得的種類；有手機才敲門鈴與推播，重複發起（沒有手機清單）不再推", async () => {
  const f = fake({ asn_relay_web_allow_create: { id: ID, status: "pending", expires_at: "t", phones: [{ node: "ph1", bell_topic: "bell-ph1" }] } });
  const r = await handleWebAllowWeb(f.deps, { user: USER, sessionId: SESSION }, "web_allow_create", { kind: "type_text", target: { device: "pc1", window: "w" } });
  assertEquals(r.status, 200);
  assertEquals(f.calls[0].args, { p_user: USER, p_session: SESSION, p_kind: "type_text", p_target: { device: "pc1", window: "w" } });
  assertEquals(f.rung.map((x) => x.topic), ["bell-ph1"]);
  assertEquals(f.created, [ID]);
  const again = fake({ asn_relay_web_allow_create: { id: ID, status: "pending", existing: true, phones: [] } });
  await handleWebAllowWeb(again.deps, { user: USER, sessionId: SESSION }, "web_allow_create", { kind: "type_text", target: {} });
  assertEquals(again.created, []);
  for (const kind of ["nope", "constructor", "__proto__", 1, null, undefined]) {
    const x = fake();
    assertEquals((await handleWebAllowWeb(x.deps, { user: USER, sessionId: SESSION }, "web_allow_create", { kind, target: {} })).status, 400, String(kind));
    assertEquals(x.calls.length, 0);
  }
});

Deno.test("錯誤碼：冷卻與同時太多 429、手機不在線 409、沒允許 403，都有白話", async () => {
  for (const [code, status] of [["cooldown", 429], ["too_many", 429], ["phone_offline", 409], ["forbidden", 403]] as const) {
    const f = fake({ asn_relay_web_allow_create: { error: code } });
    const r = await handleWebAllowWeb(f.deps, { user: USER, sessionId: SESSION }, "web_allow_create", { kind: "type_text", target: {} });
    assertEquals(r.status, status);
    assert(typeof r.body.detail === "string" && r.body.detail !== code);
    assertEquals(f.rung.length, 0);
  }
});

Deno.test("推播：第四種 web_allow 只有固定文字，網頁傳來的字（視窗名等）不會進推播內容；舊的三種內容不變", async () => {
  const m = pushMessage("tok", "web_allow") as { message: Record<string, unknown> };
  assertEquals(m.message.notification, { title: "ASN 需要你允許", body: "網頁有一件事要你在手機上允許" });
  assert(!("data" in m.message));
  const SECRET = "網頁傳來的視窗名-SECRET";
  const sent: string[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    if (fn === "asn_relay_push_recipient_node") return Promise.resolve({ data: { user: USER }, error: null });
    if (fn === "asn_relay_push_targets") return Promise.resolve({ data: { targets: [{ node: "ph1", token: "t".repeat(40) }] }, error: null });
    sent.push(fn + JSON.stringify(args));
    return Promise.resolve({ data: {}, error: null });
  };
  const fcm = { send: (_t: string, c?: unknown) => { sent.push(JSON.stringify(c)); return Promise.resolve({ status: 200, invalid: false }); } };
  const f = fake({ asn_relay_web_allow_create: { id: ID, status: "pending", phones: [{ node: "ph1", bell_topic: "b" }] } });
  f.deps.onCreated = (id) => { void notifyPush({ rpc: rpc as never, fcm }, "web_allow", "web1", id); };
  await handleWebAllowWeb(f.deps, { user: USER, sessionId: SESSION }, "web_allow_create", { kind: "type_text", target: { device: "pc1", window: SECRET } });
  await new Promise((r) => setTimeout(r, 20));
  const out = sent.filter((x) => x.includes("kind"));
  assertEquals(out, [JSON.stringify({ kind: "web_allow" })]);
  assert(!sent.join("").includes("SECRET"));
  assertEquals(pushMessage("tok", "owner_mail"), pushMessage("tok"));
  assertEquals((pushMessage("tok", "confirm", "電腦") as { message: { notification: { body: string } } }).message.notification.body, "有一個需要你確認的畫面（電腦）");
});

Deno.test("推播：同一筆允許只推一次", async () => {
  let n = 0;
  const rpc = (fn: string) => Promise.resolve({ data: fn === "asn_relay_push_recipient_node" ? { user: USER } : { targets: [{ node: "ph9", token: "t".repeat(40) }] }, error: null });
  const fcm = { send: () => { n++; return Promise.resolve({ status: 200, invalid: false }); } };
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await notifyPush({ rpc: rpc as never, fcm }, "web_allow", "web1", id);
  await notifyPush({ rpc: rpc as never, fcm }, "web_allow", "web1", id);
  assertEquals(n, 1);
});

Deno.test("常數表：到期、冷卻、同時上限、C 級有效時間（待擁有者定案的佔位值）", () => {
  assertEquals(
    [PHONE_ALLOW_TTL_SECONDS, PHONE_ALLOW_ACCOUNT_FAIL_MAX, PHONE_ALLOW_ACCOUNT_COOLDOWN_SECONDS, PHONE_ALLOW_BROWSER_FAIL_MAX, PHONE_ALLOW_BROWSER_COOLDOWN_SECONDS, PHONE_ALLOW_PENDING_MAX, PHONE_ALLOW_C_LEVEL_SECONDS],
    [60, 5, 600, 3, 300, 3, 43200],
  );
});

Deno.test("一份表兩邊一致：種類與級別、目標欄位、常數，後台資料庫的定義跟這裡逐項相同", () => {
  const sql = Deno.readTextFileSync(new URL("../../migrations/20261221550000_web_allows.sql", import.meta.url));
  const levelFn = sql.slice(sql.indexOf("function relay.web_allow_level"), sql.indexOf("function relay.web_allow_target_ok"));
  const levels = Object.fromEntries([...levelFn.matchAll(/when '(\w+)' then '([BC])'/g)].map((m) => [m[1], m[2]]));
  assertEquals(levels, Object.fromEntries(Object.entries(PHONE_ALLOW_KINDS).map(([k, v]) => [k, v.level])));
  const okFn = sql.slice(sql.indexOf("function relay.web_allow_target_ok"), sql.indexOf("function relay.web_allow_target_hash"));
  const fields: Record<string, string[]> = {};
  for (const m of okFn.matchAll(/when '(\w+)' then array\[([^\]]+)\]/g)) fields[m[1]] = [...m[2].matchAll(/'(\w+)'/g)].map((x) => x[1]).sort();
  assertEquals(fields, Object.fromEntries(Object.entries(PHONE_ALLOW_KINDS).map(([k, v]) => [k, [...v.fields].sort()])));
  const check = sql.match(/web_allows_kind_check check \(kind in \(([^)]*)\)/)![1];
  assertEquals([...check.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort(), Object.keys(PHONE_ALLOW_KINDS).sort());
  const lim = sql.slice(sql.indexOf("function relay.web_allow_limits"), sql.indexOf("function relay.web_allow_level"));
  const num = (k: string) => Number(lim.match(new RegExp(`'${k}', (\\d+)`))![1]);
  assertEquals(num("ttl_seconds"), PHONE_ALLOW_TTL_SECONDS);
  assertEquals([num("account_fail_max"), num("account_cooldown_seconds"), num("browser_fail_max"), num("browser_cooldown_seconds"), num("pending_max"), num("c_level_seconds")],
    [PHONE_ALLOW_ACCOUNT_FAIL_MAX, PHONE_ALLOW_ACCOUNT_COOLDOWN_SECONDS, PHONE_ALLOW_BROWSER_FAIL_MAX, PHONE_ALLOW_BROWSER_COOLDOWN_SECONDS, PHONE_ALLOW_PENDING_MAX, PHONE_ALLOW_C_LEVEL_SECONDS]);
});
