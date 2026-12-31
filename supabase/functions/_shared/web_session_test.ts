import { assert, assertEquals } from "jsr:@std/assert@1";
import { ACCOUNT_ACTIONS, type AuthUser } from "./account.ts";
import { SIGN_HEADER } from "./owner_sign.ts";
import { LINK_HTTPS_ONLY_ACTIONS } from "./link_uplink.ts";
import { WEB_LOCKED_ALLOWED, WEB_PIN_REQUIRED } from "./web_pin.ts";
import {
  announceWebLogin, browserLabel, DEVICE_WEB_ACTIONS, gateWebRequest, handleDeviceWebAction, handleWebAction, isWebOrigin, memoVerify, sessionIdOfToken, WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS, WEB_FORBIDDEN,
  webCorsHeaders, webCredentialCheck, webCredentialTokens, type WebDeps, webOrigins, webPreflight, type WebRequestInfo, withWebCors,
} from "./web_session.ts";

const WEB = "https://web.example.test";
const USER = "99999999-9999-4999-8999-999999999999";
const SID = "11111111-1111-4111-8111-111111111111";
const DEVICE = "d".repeat(32);
const TOKEN = "a.b.c-token-with-enough-length-0123456789";
const NODE = { id: "w1", bell_topic: "relay-bell-w1", role: "member", tenant_id: "t-1" };

type Call = { fn: string; args: Record<string, unknown> };

function fake(o: { user?: Partial<AuthUser> | null; touch?: unknown; sessionIsWeb?: boolean; origins?: string[] } = {}) {
  const calls: Call[] = [];
  const deps: WebDeps = {
    origins: o.origins ?? [WEB],
    verifyJwt: (t) => Promise.resolve(t === TOKEN || t.startsWith("tok-") ? (o.user === null ? null : { id: USER, email: null, name: null, sessionId: SID, ...(o.user ?? {}) }) : null),
    sha256Hex: (s) => Promise.resolve("h(" + s + ")"),
    rpc: (fn, args) => {
      calls.push({ fn, args });
      if (fn === "asn_relay_web_touch") return Promise.resolve({ data: o.touch ?? { node: NODE, created: false }, error: null });
      if (fn === "asn_relay_web_session_is_web") return Promise.resolve({ data: o.sessionIsWeb ?? false, error: null });
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { deps, calls };
}

const req = (o: Partial<WebRequestInfo> = {}): WebRequestInfo => ({
  action: "list", origin: WEB, hasKey: false, device: DEVICE, userHeader: "Bearer " + TOKEN, userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537", ...o,
});

Deno.test("網頁節點打 list：通過，拿到網頁節點；舊程式沒有這條分支（沒金鑰一律 401）", async () => {
  const { deps, calls } = fake();
  const g = await gateWebRequest(deps, req());
  assertEquals(g.kind, "web");
  if (g.kind === "web") {
    assertEquals(g.me, NODE);
    assertEquals(g.sessionId, SID);
    assertEquals(g.user.id, USER);
  }
  assertEquals(calls.length, 1);
  assertEquals(calls[0].args.p_create, true, "放行清單內的動作才可以建立登入記錄");
  assertEquals(calls[0].args.p_device_hash, "h(asn-web-device:" + DEVICE + ")", "瀏覽器代號只以雜湊送進資料庫");
  assertEquals(calls[0].args.p_label, "Chrome（Windows）");
});

Deno.test("#6843 資料庫交出的登入期限跟著節點走；舊資料庫沒有、或不是整數就不帶", async () => {
  const me = async (ends_at: unknown) => {
    const g = await gateWebRequest(fake({ touch: { node: { ...NODE, ends_at }, created: false } }).deps, req());
    return g.kind === "web" ? g.me : g.kind;
  };
  assertEquals(await me(1_800_000_000), { ...NODE, ends_at: 1_800_000_000 });
  for (const bad of [undefined, null, "1800000000", 1.5]) assertEquals(await me(bad), NODE, String(bad));
});

Deno.test("放行清單內的每個動作都能通過", async () => {
  for (const a of WEB_ALLOWED_ACTIONS) {
    const g = await gateWebRequest({ ...fake().deps, pin: true }, req({ action: a }));
    assertEquals(g.kind, "web", a);
  }
});

Deno.test("node_create 與各種決定類動作：403 web_forbidden（新定義的錯誤碼），不建立登入記錄", async () => {
  for (const a of ["node_create", "node_claim", "perm_req_decide", "secret_reply", "term_view_accept", "launch_result", "acct_switch_result", "device_code_approve", "register", "reissue", "invite"]) {
    const known = await gateWebRequest(fake().deps, req({ action: a }));
    assertEquals(known.kind === "reply" ? [known.status, known.body.error] : known.kind, [403, WEB_FORBIDDEN], a);
    const f = fake({ touch: { error: "unknown" } });
    const fresh = await gateWebRequest(f.deps, req({ action: a }));
    assertEquals(fresh.kind === "reply" ? [fresh.status, fresh.body.error] : fresh.kind, [403, WEB_FORBIDDEN], a);
    assertEquals(f.calls[0].args.p_create, false, a + "：不能因為打了禁止的動作就建立登入記錄");
  }
});

Deno.test("沒帶動作、不認得的動作：一律拒絕（預設拒絕）", async () => {
  for (const a of [null, "", "brand_new_action", "room_whatever", "web_other"]) {
    const g = await gateWebRequest(fake().deps, req({ action: a }));
    assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [403, WEB_FORBIDDEN], String(a));
  }
});

Deno.test("帳號動作（ACCOUNT_ACTIONS）：網頁憑證打進來一律先過放行清單，全部 403，不會被當成帳號動作處理", async () => {
  const opened = ["account_settings", "account_device_prefs", "account_chat_pins", "account_projects", "account_name"];
  assertEquals([...ACCOUNT_ACTIONS].filter((a) => WEB_ALLOWED_ACTIONS.has(a)).sort(), [...opened].sort(), "帳號動作只放行這四個（#4384、#5711）");
  for (const a of [...ACCOUNT_ACTIONS].filter((x) => !opened.includes(x))) {
    assert(!WEB_ALLOWED_ACTIONS.has(a), a + " 不在放行清單");
    const g = await gateWebRequest(fake().deps, req({ action: a }));
    assertEquals(g.kind === "reply" ? g.status : g.kind, 403, a);
  }
});

Deno.test("網頁來源沒有 session_id：一律拒絕（401）；走網頁路線（帶瀏覽器代號）也一樣", async () => {
  const f = fake({ user: { sessionId: null } });
  const g = await gateWebRequest(f.deps, req({ origin: WEB }));
  assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [401, "unauthorized"]);
  assertEquals(f.calls, [], "不打資料庫");
  const bad = await gateWebRequest(fake({ user: { sessionId: "not-a-uuid" } }).deps, req());
  assertEquals(bad.kind === "reply" ? bad.status : bad.kind, 401);
});

Deno.test("電腦與手機的路徑照舊：沒有瀏覽器代號、也不是網頁來源，不管憑證有沒有 session_id 都不進網頁分支", async () => {
  const f = fake({ user: { sessionId: null } });
  for (const o of [
    { device: null, origin: null, hasKey: true }, // 一般節點金鑰請求
    { device: null, origin: null, hasKey: false }, // 沒金鑰（之後由原本的 401 處理）
    { device: null, origin: "https://other.example.test", hasKey: true, userHeader: "Bearer " + TOKEN },
    { device: DEVICE, origin: null, hasKey: true }, // 帶金鑰的非網頁來源：照舊
  ]) {
    assertEquals((await gateWebRequest(f.deps, req(o))).kind, "none");
  }
  assertEquals(f.calls, []);
});

Deno.test("沒設網頁版網域：網頁分支整個停用，帶瀏覽器代號一律 403，不驗憑證、不打資料庫（不寫登入記錄、不建節點、不發通知）", async () => {
  for (const o of [WEB, null, "https://evil.example.test"]) {
    for (const action of ["list", "node_create", "web_logout_all"]) {
      let verified = 0;
      const f = fake({ origins: [] });
      const v = f.deps.verifyJwt;
      f.deps.verifyJwt = (t) => { verified++; return v(t); };
      const g = await gateWebRequest(f.deps, req({ origin: o, action }));
      assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [403, WEB_FORBIDDEN], `${o}/${action}`);
      assertEquals([f.calls.length, verified], [0, 0]);
    }
  }
  // 沒帶瀏覽器代號、沒帶金鑰：照舊交給後面的流程
  assertEquals((await gateWebRequest(fake({ origins: [] }).deps, req({ device: null, origin: null }))).kind, "none");
});

Deno.test("有設網域，但 Origin 不在清單裡（或根本沒有 Origin）：同樣 403，什麼都不寫", async () => {
  for (const o of ["https://evil.example.test", WEB + ".evil.test", "http://web.example.test", null]) {
    const f = fake();
    const g = await gateWebRequest(f.deps, req({ origin: o }));
    assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [403, WEB_FORBIDDEN], String(o));
    assertEquals(f.calls, [], String(o));
  }
});

Deno.test("網頁來源帶節點金鑰：403（網頁不持有金鑰）", async () => {
  const g = await gateWebRequest(fake().deps, req({ hasKey: true }));
  assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [403, WEB_FORBIDDEN]);
});

Deno.test("被登出的網頁打任何動作都回 401（放行與禁止的動作都一樣）", async () => {
  for (const a of ["list", "inbox", "web_sessions_list", "node_create", "perm_req_decide", "whatever"]) {
    for (const error of ["signed_out", "forbidden"]) {
      const g = await gateWebRequest(fake({ touch: { error } }).deps, req({ action: a }));
      assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [401, "unauthorized"], a + "/" + error);
    }
  }
});

Deno.test("憑證無效、瀏覽器代號格式不對、沒有登入憑證標頭：401", async () => {
  for (const o of [{ userHeader: null }, { userHeader: "Bearer tok-" + "x".repeat(20) + "!bad" }, { device: "short" }, { device: null, origin: WEB }, { userHeader: "Bearer " + "z".repeat(30) }]) {
    const g = await gateWebRequest(fake().deps, req(o));
    assertEquals(g.kind === "reply" ? g.status : g.kind, 401, JSON.stringify(o));
  }
  const g = await gateWebRequest(fake({ user: null }).deps, req());
  assertEquals(g.kind === "reply" ? g.status : g.kind, 401);
});

Deno.test("資料庫回的各種錯誤：名額滿 429、帳號停用 403、其他 400；資料庫壞掉 500", async () => {
  const code = async (touch: unknown) => {
    const g = await gateWebRequest(fake({ touch }).deps, req());
    return g.kind === "reply" ? g.status : g.kind;
  };
  assertEquals(await code({ error: "too_many" }), 429);
  const full = await gateWebRequest(fake({ touch: { error: "too_many" } }).deps, req());
  assertEquals(full.kind === "reply" && (full.body as { error?: string }).error, "web_full", "跟一般的太頻繁分得開");
  assertEquals(await code({ error: "tenant_inactive" }), 403);
  assertEquals(await code({ error: "something_else" }), 400);
  assertEquals(await code({ error: "bad_request" }), 401);
  assertEquals(await code({ node: { id: 1 } }), 500, "節點資料不完整");
  const f = fake();
  f.deps.rpc = () => Promise.resolve({ data: null, error: { message: "boom" } });
  const g = await gateWebRequest(f.deps, req());
  assertEquals(g.kind === "reply" ? g.status : g.kind, 500);
});

Deno.test("新瀏覽器第一次登入：把資料庫寄出的通知交給呼叫端（敲門鈴、推手機）；一般請求不帶", async () => {
  const notice = { notify: "sent", bell_topics: ["b1", "b2", 5], mail_id: "m-1" };
  const first = await gateWebRequest(fake({ touch: { node: NODE, created: true, first: true, notice } }).deps, req());
  assertEquals(first.kind === "web" ? first.notice : "x", { notify: "sent", bell_topics: ["b1", "b2"], mail_id: "m-1" });
  const again = await gateWebRequest(fake({ touch: { node: NODE, created: true, first: false, notice: null } }).deps, req());
  assertEquals(again.kind === "web" ? again.notice : "x", null);
  const plain = await gateWebRequest(fake().deps, req());
  assertEquals(plain.kind === "web" ? plain.notice : "x", null);
});

Deno.test("跨來源：預檢只認網頁版網域；回確切網址、不用 *、不允許帶 cookie；其他來源沒有任何許可標頭", () => {
  const origins = [WEB];
  const pre = (origin: string | null) => webPreflight(origins, new Request("https://x.test/relay?action=list", { method: "OPTIONS", headers: origin ? { origin } : {} }));
  const ok = pre(WEB)!;
  assertEquals(ok.status, 204);
  assertEquals(ok.headers.get("access-control-allow-origin"), WEB);
  assertEquals(ok.headers.get("vary"), "origin");
  assertEquals(ok.headers.get("access-control-allow-credentials"), null);
  assert(ok.headers.get("access-control-allow-headers")!.includes("x-asn-web") && ok.headers.get("access-control-allow-headers")!.includes("x-asn-user"));
  for (const o of ["https://evil.example.test", WEB + ".evil.test", "http://web.example.test", "https://web.example.test:8443", "null", null]) {
    assertEquals(pre(o), null, String(o));
    assertEquals(webCorsHeaders(origins, o), null, String(o));
  }
  assertEquals(webPreflight(origins, new Request("https://x.test", { method: "GET", headers: { origin: WEB } })), null, "不是預檢");
  assertEquals(webPreflight([], new Request("https://x.test", { method: "OPTIONS", headers: { origin: WEB } })), null, "沒設網域＝誰都不給");
  // 一般回應補標頭：網頁來源有，其他來源原樣
  const res = withWebCors(origins, new Request("https://x.test", { headers: { origin: WEB } }), new Response("{}", { status: 403 }));
  assertEquals([res.status, res.headers.get("access-control-allow-origin")], [403, WEB]);
  const other = withWebCors(origins, new Request("https://x.test", { headers: { origin: "https://evil.example.test" } }), new Response("{}"));
  assertEquals(other.headers.get("access-control-allow-origin"), null);
});

Deno.test("網域設定：只收 https（或本機測試用的 http://localhost）的確切網址；其他值略過；沒設是空", () => {
  assertEquals(webOrigins(() => undefined), []);
  assertEquals(webOrigins(() => ""), []);
  assertEquals(webOrigins(() => " https://a.test , http://localhost:5173 ,https://b.test/ , http://a.test, https://c.test/path, nonsense, *"), ["https://a.test", "http://localhost:5173", "https://b.test"]);
  assert(isWebOrigin(["https://a.test"], "https://a.test") && !isWebOrigin(["https://a.test"], "https://a.test/") && !isWebOrigin([], "https://a.test") && !isWebOrigin(["https://a.test"], null));
});

// ---- session_id 解碼 ----
const b64u = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (payload: unknown) => `${b64u({ alg: "ES256" })}.${b64u(payload)}.sig`;

Deno.test("sessionIdOfToken：取同一個憑證裡的 session_id；格式不對、沒有、sub 對不上都是 null", () => {
  assertEquals(sessionIdOfToken(jwt({ sub: USER, session_id: SID }), USER), SID);
  assertEquals(sessionIdOfToken(jwt({ sub: USER, session_id: SID.toUpperCase() })), SID, "一律小寫");
  assertEquals(sessionIdOfToken(jwt({ sub: USER })), null, "缺值");
  assertEquals(sessionIdOfToken(jwt({ sub: USER, session_id: "abc" })), null);
  assertEquals(sessionIdOfToken(jwt({ sub: USER, session_id: 5 })), null);
  assertEquals(sessionIdOfToken(jwt({ sub: "someone-else", session_id: SID }), USER), null);
  assertEquals(sessionIdOfToken("not-a-jwt"), null);
  assertEquals(sessionIdOfToken("a.%%%.c"), null);
});

// ---- 網頁憑證不能走網頁路線之外 ----
Deno.test("網頁登入的憑證在網頁路線之外：被認出是網頁（回 web），呼叫端回 403；一般憑證與沒有 session_id 的憑證不受影響", async () => {
  const web = fake({ sessionIsWeb: true });
  assertEquals(await webCredentialCheck(web.deps, [null, TOKEN], new Map()), "web");
  const plain = fake({ sessionIsWeb: false });
  assertEquals(await webCredentialCheck(plain.deps, [TOKEN], new Map()), "no");
  const none = fake({ user: { sessionId: null }, sessionIsWeb: true });
  assertEquals(await webCredentialCheck(none.deps, [TOKEN], new Map()), "no", "缺 session_id＝電腦與手機的舊憑證，照舊");
  assertEquals(none.calls, []);
  assertEquals(await webCredentialCheck(plain.deps, [null, undefined], new Map()), "no");
  // 兩個憑證任一個是網頁就擋
  assertEquals(await webCredentialCheck(web.deps, ["tok-1" + "x".repeat(20), TOKEN], new Map()), "web");
});

Deno.test("網頁憑證檢查：資料庫查不出來時寧可擋（error）；網頁 session 永久記住；一般 session 只記一分鐘", async () => {
  const f = fake();
  f.deps.rpc = () => Promise.resolve({ data: null, error: { message: "down" } });
  assertEquals(await webCredentialCheck(f.deps, [TOKEN], new Map()), "error");
  const g = fake();
  g.deps.verifyJwt = () => Promise.reject(new Error("net"));
  assertEquals(await webCredentialCheck(g.deps, [TOKEN], new Map()), "error");
  // 快取
  let t = 1000;
  const cache = new Map<string, number>();
  const a = fake({ sessionIsWeb: false });
  await webCredentialCheck(a.deps, [TOKEN], cache, () => t);
  await webCredentialCheck(a.deps, [TOKEN], cache, () => t + 30_000);
  assertEquals(a.calls.filter((c) => c.fn === "asn_relay_web_session_is_web").length, 1, "一分鐘內不重查");
  await webCredentialCheck(a.deps, [TOKEN], cache, () => t + 61_000);
  assertEquals(a.calls.filter((c) => c.fn === "asn_relay_web_session_is_web").length, 2);
  const w = fake({ sessionIsWeb: true });
  const c2 = new Map<string, number>();
  await webCredentialCheck(w.deps, [TOKEN], c2, () => t);
  t += 10 * 3600_000;
  assertEquals(await webCredentialCheck(w.deps, [TOKEN], c2, () => t), "web");
  assertEquals(w.calls.length, 1, "網頁 session 查一次就永久記住");
});

// ---- 網頁專用動作 ----
Deno.test("web_sessions_list／web_logout_all：只用閘道驗過的使用者；登出回網頁節點的門鈴", async () => {
  const calls: Call[] = [];
  const rpc: WebDeps["rpc"] = (fn, args) => {
    calls.push({ fn, args });
    return Promise.resolve({ data: fn === "asn_relay_web_logout_all" ? { count: 2, bell_topics: ["b1", 7, "b2"] } : [{ node: "w1", browser: "Chrome（Windows）", current: true }], error: null });
  };
  const who = { user: { id: USER, email: null, name: null }, sessionId: SID, me: { id: "w1" } };
  const l = await handleWebAction({ rpc }, "web_sessions_list", who);
  assertEquals([l?.status, (l?.body.sessions as unknown[]).length], [200, 1]);
  assertEquals(calls[0], { fn: "asn_relay_web_sessions_list", args: { p_user: USER, p_session: SID } });
  const o = await handleWebAction({ rpc }, "web_logout_all", who);
  assertEquals([o?.status, o?.body, o?.bellTopics], [200, { ok: true, count: 2 }, ["b1", "b2"]]);
  assertEquals(calls[1], { fn: "asn_relay_web_logout_all", args: { p_user: USER } });
  assertEquals(await handleWebAction({ rpc }, "list", who), null);
  const bad = await handleWebAction({ rpc: () => Promise.resolve({ data: null, error: { message: "x" } }) }, "web_logout_all", who);
  assertEquals(bad?.status, 500);
});

const logoutRpc = (result: unknown) => {
  const calls: Call[] = [];
  const rpc: WebDeps["rpc"] = (fn, args) => {
    calls.push({ fn, args });
    return Promise.resolve({ data: result, error: null });
  };
  return { rpc, calls };
};
const WHO = { user: { id: USER, email: null, name: null }, sessionId: SID, me: { id: "w1" } };

Deno.test("議題第 3 項：網頁按「登出這台」只登出自己這一筆（閘道驗過的網頁節點），不看請求本文；回那筆的門鈴", async () => {
  const { rpc, calls } = logoutRpc({ count: 1, bell_topics: ["bell-w1"] });
  const r = await handleWebAction({ rpc }, "web_logout", WHO, () => Promise.resolve({ node: "w9" }));
  assertEquals([r?.status, r?.body, r?.bellTopics], [200, { ok: true, count: 1 }, ["bell-w1"]]);
  assertEquals(calls, [{ fn: "asn_relay_web_logout_one", args: { p_user: USER, p_node: "w1" } }]);
});

Deno.test("議題第 4 項：網頁從清單登出指定的一筆；別人帳號的回 404 白話；本文不對 400 且不打資料庫；資料庫壞 500", async () => {
  const ok = logoutRpc({ count: 1, bell_topics: ["bell-w2"] });
  const r = await handleWebAction({ rpc: ok.rpc }, "web_logout_node", WHO, () => Promise.resolve({ node: "w2" }));
  assertEquals([r?.status, r?.bellTopics], [200, ["bell-w2"]]);
  assertEquals(ok.calls, [{ fn: "asn_relay_web_logout_one", args: { p_user: USER, p_node: "w2" } }]);
  const other = await handleWebAction(logoutRpc({ error: "not_found" }), "web_logout_node", WHO, () => Promise.resolve({ node: "zz" }));
  assertEquals([other?.status, other?.body.error, other?.bellTopics], [404, "not_found", []]);
  assert(typeof other?.body.message === "string" && !/[A-Za-z_]{4,}/.test(other.body.message as string), "白話");
  for (const b of [null, {}, { node: 5 }, { node: "bad id!" }]) {
    const none = logoutRpc({ count: 1 });
    const x = await handleWebAction({ rpc: none.rpc }, "web_logout_node", WHO, () => Promise.resolve(b));
    assertEquals([x?.status, none.calls.length], [400, 0], JSON.stringify(b));
  }
  const broken = await handleWebAction({ rpc: () => Promise.resolve({ data: null, error: { message: "x" } }) }, "web_logout_node", WHO, () => Promise.resolve({ node: "w2" }));
  assertEquals(broken?.status, 500);
});

const KEY = "k".repeat(43);

Deno.test("#8538 網頁交公鑰：只用閘道驗過的使用者與這次登入，本文帶的節點、使用者一律不看；成功回 200", async () => {
  const { rpc, calls } = logoutRpc({ ok: true });
  const r = await handleWebAction({ rpc }, "web_key_publish", WHO, () => Promise.resolve({ sign_pub: KEY, node: "w9", user: "x", session: "y" }));
  assertEquals([r?.status, r?.body, r?.bellTopics], [200, { ok: true }, []]);
  assertEquals(calls, [{ fn: "asn_relay_web_key_publish", args: { p_user: USER, p_session: SID, p_sign_pub: KEY } }]);
});

Deno.test("#8538 網頁交公鑰：格式不對 400 不打資料庫；鎖住回 web_pin；登入已失效或不是自己的 401；資料庫壞或不認得的錯誤 500", async () => {
  for (const b of [null, {}, { sign_pub: 5 }, { sign_pub: "k".repeat(42) }, { sign_pub: "k".repeat(44) }, { sign_pub: "a+b/".padEnd(43, "c") }]) {
    const none = logoutRpc({ ok: true });
    const x = await handleWebAction({ rpc: none.rpc }, "web_key_publish", WHO, () => Promise.resolve(b));
    assertEquals([x?.status, none.calls.length], [400, 0], JSON.stringify(b));
  }
  const at = async (result: unknown) => await handleWebAction(logoutRpc(result), "web_key_publish", WHO, () => Promise.resolve({ sign_pub: KEY }));
  const locked = await at({ error: "locked" });
  assertEquals([locked?.status, locked?.body.error, locked?.body.pin], [403, WEB_PIN_REQUIRED, "enter"]);
  for (const e of ["not_found", "forbidden"]) assertEquals([(await at({ error: e }))?.status, (await at({ error: e }))?.body], [401, { error: "unauthorized" }], e);
  assertEquals((await at({ error: "bad_request" }))?.status, 500);
  assertEquals((await at(null))?.status, 500);
  const broken = await handleWebAction({ rpc: () => Promise.resolve({ data: null, error: { message: "x" } }) }, "web_key_publish", WHO, () => Promise.resolve({ sign_pub: KEY }));
  assertEquals(broken?.status, 500);
});

Deno.test("#8538 網頁交公鑰：B 級、在放行清單；鎖著的網頁在閘道就被擋（不在鎖住可用的名單）；只走 HTTPS，不走常駐連線", async () => {
  assert(WEB_ALLOWED_ACTIONS.has("web_key_publish") && WEB_ACTION_LEVELS.B.includes("web_key_publish"));
  assert(!WEB_LOCKED_ALLOWED.has("web_key_publish"));
  assert(LINK_HTTPS_ONLY_ACTIONS.has("web_key_publish"));
  const { deps, calls } = fake({ touch: { node: NODE, created: false, pin: "enter" } });
  const g = await gateWebRequest({ ...deps, pin: true }, req({ action: "web_key_publish" }));
  assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [403, WEB_PIN_REQUIRED]);
  assertEquals(calls.map((c) => c.fn), ["asn_relay_web_touch"]);
});

Deno.test("#9425 網頁要帳本密碼：只用閘道驗過的使用者與這次登入，每次帶一把新的隨機值去換，回資料庫留著的那一把", async () => {
  const { rpc, calls } = logoutRpc({ id: "k1", key: KEY, extra: "x" });
  const at = () => handleWebAction({ rpc }, "web_ledger_key", WHO, () => Promise.resolve({ user: "x", session: "y", key: "z" }));
  assertEquals([(await at())?.status, (await at())?.body], [200, { id: "k1", key: KEY }]);
  const secrets = calls.map((c) => String(c.args.p_secret));
  assert(secrets.every((s) => /^[A-Za-z0-9_-]{43}$/.test(s)) && new Set(secrets).size === 2, secrets.join());
  assertEquals(calls.map(({ fn, args }) => [fn, args.p_user, args.p_session]), Array(2).fill(["asn_relay_web_ledger_key", USER, SID]));
});

Deno.test("#9425 網頁要帳本密碼：鎖住回 web_pin；登入已失效或不是自己的 401；資料庫壞、少欄位、不認得的錯誤 500，都不帶密碼", async () => {
  const at = async (result: unknown) => await handleWebAction(logoutRpc(result), "web_ledger_key", WHO);
  const locked = await at({ error: "locked" });
  assertEquals([locked?.status, locked?.body.error, locked?.body.pin], [403, WEB_PIN_REQUIRED, "enter"]);
  for (const e of ["not_found", "forbidden"]) assertEquals([(await at({ error: e }))?.status, (await at({ error: e }))?.body], [401, { error: "unauthorized" }], e);
  for (const r of [null, {}, { id: "k1" }, { key: KEY }, { error: "bad_request" }]) assertEquals([(await at(r))?.status, (await at(r))?.body], [500, { error: "internal" }], JSON.stringify(r));
  const broken = await handleWebAction({ rpc: () => Promise.resolve({ data: { id: "k1", key: KEY }, error: { message: "x" } }) }, "web_ledger_key", WHO);
  assertEquals([broken?.status, broken?.body], [500, { error: "internal" }]);
});

Deno.test("#9425 網頁要帳本密碼：B 級、在放行清單；鎖著的網頁在閘道就被擋；只走 HTTPS，不走常駐連線", async () => {
  assert(WEB_ALLOWED_ACTIONS.has("web_ledger_key") && WEB_ACTION_LEVELS.B.includes("web_ledger_key"));
  assert(!WEB_LOCKED_ALLOWED.has("web_ledger_key"));
  assert(LINK_HTTPS_ONLY_ACTIONS.has("web_ledger_key"));
  const { deps, calls } = fake({ touch: { node: NODE, created: false, pin: "enter" } });
  const g = await gateWebRequest({ ...deps, pin: true }, req({ action: "web_ledger_key" }));
  assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [403, WEB_PIN_REQUIRED]);
  assertEquals(calls.map((c) => c.fn), ["asn_relay_web_touch"]);
});

const signDeps = (result: unknown, user: string | null = USER) => {
  const calls: Call[] = [];
  return {
    calls,
    deps: {
      verifyJwt: (t: string) => Promise.resolve(user && t === TOKEN ? { id: user, email: null, name: null } : null),
      rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data: result, error: null }); },
    },
  };
};

Deno.test("議題第 5 項：設備頁的清單、登出一筆、登出全部都要本人簽章，送請求的節點是金鑰所屬那台；登出全部不看本文、明講 p_all", async () => {
  const me = { id: "pc1" };
  const l = signDeps({ sessions: [{ node: "w1" }] });
  const lr = await handleDeviceWebAction(l.deps, me, "device_web_sessions", "Bearer " + TOKEN, null);
  assertEquals([lr.status, lr.body], [200, { sessions: [{ node: "w1" }] }]);
  assertEquals(l.calls, [{ fn: "asn_relay_device_web_sessions", args: { p_user: USER, p_actor: "pc1" } }]);
  const one = signDeps({ count: 1, bell_topics: ["bell-w1"] });
  const or = await handleDeviceWebAction(one.deps, me, "device_web_logout", "Bearer " + TOKEN, { node: "w1" });
  assertEquals([or.status, or.body, or.bellTopics], [200, { ok: true, count: 1 }, ["bell-w1"]]);
  assertEquals(one.calls, [{ fn: "asn_relay_device_web_logout", args: { p_user: USER, p_actor: "pc1", p_node: "w1", p_all: false } }]);
  const all = signDeps({ count: 2, bell_topics: ["a", "b"] });
  const ar = await handleDeviceWebAction(all.deps, me, "device_web_logout_all", "Bearer " + TOKEN, { node: "w1" });
  assertEquals([ar.status, ar.body, ar.bellTopics], [200, { ok: true, count: 2 }, ["a", "b"]]);
  assertEquals(all.calls, [{ fn: "asn_relay_device_web_logout", args: { p_user: USER, p_actor: "pc1", p_node: null, p_all: true } }]);
  for (const a of DEVICE_WEB_ACTIONS) {
    const n = signDeps({ count: 1 }, null);
    const r = await handleDeviceWebAction(n.deps, me, a, "Bearer " + TOKEN, { node: "w1" });
    assertEquals([r.status, n.calls.length], [401, 0], a + " 沒簽章");
  }
  const bad = signDeps({ count: 1 });
  assertEquals((await handleDeviceWebAction(bad.deps, me, "device_web_logout", "Bearer " + TOKEN, {})).status, 400);
  assertEquals(bad.calls.length, 0);
  const nf = signDeps({ error: "not_found" });
  assertEquals((await handleDeviceWebAction(nf.deps, me, "device_web_logout", "Bearer " + TOKEN, { node: "zz" })).status, 404);
  const unknown = signDeps({ count: 1 });
  assertEquals((await handleDeviceWebAction(unknown.deps, me, "device_web_logout_some", "Bearer " + TOKEN, { node: "w1" })).status, 400);
  assertEquals(unknown.calls.length, 0, "不認得的動作不打資料庫，也不會被當成登出全部");
});

Deno.test("設備頁的錯誤：別台設備管別人帳號 403 白話；資料庫回不認得的錯誤碼當後台問題 500，不當成請求不對", async () => {
  const me = { id: "pc2" };
  const plain = (m: unknown) => typeof m === "string" && !/[A-Za-z_]{4,}/.test(m);
  for (const a of DEVICE_WEB_ACTIONS) {
    const no = signDeps({ error: "not_owner" });
    const r = await handleDeviceWebAction({ ...no.deps, pin: true }, me, a, "Bearer " + TOKEN, { node: "w1", pin: "482913" });
    assertEquals([r.status, r.body.error, r.bellTopics], [403, "not_owner", []], a);
    assert(plain(r.body.message), a + " 白話");
  }
  const weird = signDeps({ error: "something_new" });
  const w = await handleDeviceWebAction(weird.deps, me, "device_web_logout", "Bearer " + TOKEN, { node: "w1" });
  assertEquals([w.status, w.body.error], [500, "internal"]);
  const none = signDeps({ count: 1 }, null);
  const u = await handleDeviceWebAction(none.deps, me, "device_web_sessions", "Bearer " + TOKEN, null);
  assertEquals(u.status, 401);
  assert(plain(u.body.message), "401 也要白話");
});

Deno.test("網頁憑證放在本人簽章標頭打設備頁動作：被認出是網頁（回 web），不會進設備頁的處理", async () => {
  for (const a of DEVICE_WEB_ACTIONS) {
    const r = new Request("https://x/relay?action=" + a, { method: "POST", headers: { [SIGN_HEADER]: "Bearer " + TOKEN } });
    const tokens = webCredentialTokens(r, a, () => false);
    assertEquals(tokens, [TOKEN], a);
    assertEquals(await webCredentialCheck(fake({ sessionIsWeb: true }).deps, tokens, new Map()), "web", a);
  }
});

Deno.test("網頁打電腦手機版的清單與登出：閘道一律 403，不往下走", async () => {
  for (const a of DEVICE_WEB_ACTIONS) {
    const { deps } = fake();
    const g = await gateWebRequest(deps, req({ action: a }));
    assertEquals(g.kind === "reply" ? [g.status, g.body.error] : g.kind, [403, WEB_FORBIDDEN], a);
  }
});

Deno.test("memoVerify：只記成功的結果、過了時間就重驗", async () => {
  let n = 0, t = 0;
  const v = memoVerify((tok) => { n++; return Promise.resolve(tok === "good" ? { id: USER, email: null, name: null } : null); }, 3000, () => t);
  await v("good"); await v("good");
  assertEquals(n, 1);
  t = 3001; await v("good");
  assertEquals(n, 2);
  await v("bad"); await v("bad");
  assertEquals(n, 4, "失敗不記");
});

Deno.test("browserLabel：只取瀏覽器與系統名稱，不存完整 User-Agent", () => {
  assertEquals(browserLabel("Mozilla/5.0 (Windows NT 10.0; Win64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0"), "Edge（Windows）");
  assertEquals(browserLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605 Version/17.0 Safari/605.1.15"), "Safari（macOS）");
  assertEquals(browserLabel("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0"), "Firefox（Linux）");
  assertEquals(browserLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1"), "Safari（iOS）");
  assertEquals(browserLabel("curl/8.0"), "瀏覽器");
  assertEquals(browserLabel(null), "瀏覽器");
  assert(!browserLabel("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0.6723.92 Safari/537.36").includes("130"));
});

const FUNCS = new URL("../", import.meta.url);
const readSrc = (p: string) => Deno.readTextFileSync(new URL(p, FUNCS)).replace(/\r\n/g, "\n");
const indexSrc = readSrc("relay/index.ts");
const stripLineComments = (s: string) => s.replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/.*$/gm, "");

const WEB_LIST_NAMES = new Set(["WEB_ALLOWED_ACTIONS", "WEB_DENIED_ACTIONS"]);
const DISPATCH_FILES = [
  { path: "relay/index.ts", own: false },
  { path: "_shared/rooms.ts", own: true, roomPrefix: true },
  { path: "_shared/web_session.ts", own: true },
];

type DispatchSrc = { code: string; names: Map<string, unknown>; roomPrefix?: boolean };

async function loadDispatchSrc(path: string, own: boolean, roomPrefix = false): Promise<DispatchSrc> {
  const code = stripLineComments(readSrc(path));
  const at = new URL(path, FUNCS);
  const names = new Map<string, unknown>();
  if (own) for (const [k, v] of Object.entries(await import(at.href))) names.set(k, v);
  for (const m of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(\.[^"]+\.ts)"/g)) {
    const mod = await import(new URL(m[2], at).href);
    for (const part of m[1].split(",")) {
      const [orig, alias] = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/);
      if (orig) names.set((alias ?? orig).trim(), mod[orig.trim()]);
    }
  }
  return { code, names, roomPrefix };
}

function collectActions(files: DispatchSrc[], skip: ReadonlySet<string> = WEB_LIST_NAMES): { actions: Set<string>; unresolved: string[] } {
  const actions = new Set<string>();
  const unresolved: string[] = [];
  const take = (name: string, v: unknown) => {
    if (v instanceof Set) for (const a of v) actions.add(String(a));
    else if (typeof v === "string") actions.add(v);
    else unresolved.push(name);
  };
  for (const f of files) {
    for (const m of f.code.matchAll(/\b([A-Z][A-Z0-9_]*)\.has\(action\b/g)) if (!skip.has(m[1])) take(m[1], f.names.get(m[1]));
    for (const m of f.code.matchAll(/\baction [!=]== ([A-Z][A-Z0-9_]*)\b/g)) take(m[1], f.names.get(m[1]));
    for (const m of f.code.matchAll(/\baction [!=]== "([a-z0-9_]+)"/g)) actions.add(m[1]);
    if (f.roomPrefix) for (const m of f.code.matchAll(/"(room_[a-z0-9_]+)"/g)) actions.add(m[1]);
  }
  return { actions, unresolved };
}

const ODD_DISPATCH = /switch\s*\(\s*action\b|[=!]==?\s*action\b|\.includes\(\s*action\b|(?<![.\w])action\s*[=!]=(?!=)|(?<![.\w])action\??\.startsWith\((?!"room_"\))|\b[a-z]\w*\.has\(\s*action\b/g;
const oddDispatch = (code: string) => [...code.matchAll(ODD_DISPATCH)].map((m) => m[0]);

const dispatchSrcs = await Promise.all(DISPATCH_FILES.map((f) => loadDispatchSrc(f.path, f.own, f.roomPrefix)));
const dispatched = () => collectActions(dispatchSrcs).actions;

const LEVEL_OF = new Map<string, string>();
const LEVEL_DUPES: string[] = [];
for (const [lv, list] of Object.entries(WEB_ACTION_LEVELS)) for (const a of list) {
  if (LEVEL_OF.has(a)) LEVEL_DUPES.push(a);
  LEVEL_OF.set(a, lv);
}

Deno.test("守門：自動收集分派的動作，看得到集合、常數、字面三種寫法，找不到定義的名字就紅", () => {
  const fake = (code: string, names: Record<string, unknown> = {}, roomPrefix = false): DispatchSrc => ({ code, names: new Map(Object.entries(names)), roomPrefix });
  const r = collectActions([
    fake(
      'if (FOO_ACTIONS.has(action)) x(); if (ZZ_OPS.has(action as string)) q(); if (action === BAR_ACTION) y(); if (action === "baz") z(); if (action !== "qux2") u(); if (GHOST_ACTIONS.has(action)) w(); if (WEB_DENIED_ACTIONS.has(action)) v();',
      { FOO_ACTIONS: new Set(["foo_a", "foo_b"]), ZZ_OPS: new Set(["zz_op"]), BAR_ACTION: "bar" },
    ),
    fake('const OWN = new Set(["room_make"]); if (action === "room_say") s();', {}, true),
  ]);
  assertEquals([...r.actions].sort(), ["bar", "baz", "foo_a", "foo_b", "qux2", "room_make", "room_say", "zz_op"]);
  assertEquals(r.unresolved, ["GHOST_ACTIONS"]);
  const real = collectActions(dispatchSrcs);
  assertEquals(real.unresolved, [], "分派用到的集合或常數找不到定義：" + real.unresolved.join("、"));
  for (const a of ["fp_show_request", "fp_show_take", "quota_read", "node_rotate_key", "room_create", "room_post", "web_sessions_list", "web_logout_all", "web_logout", "web_logout_node", "device_web_sessions", "device_web_logout", "device_web_logout_all"]) {
    assert(real.actions.has(a), "應該收得到 " + a);
  }
});

Deno.test("守門：分派只准用認得的寫法（switch、反過來比、includes、非嚴格比較、別的前綴、小寫集合都紅）", () => {
  for (const bad of ['switch (action) { case "zz": }', 'if ("zz" === action) x();', 'if (["zz"].includes(action ?? "")) x();', 'if (action == "zz") x();', 'if (action?.startsWith("zz_")) x();', 'if (ops.has(action)) x();']) {
    assert(oddDispatch(bad).length > 0, "應該認出：" + bad);
  }
  for (const ok of ['if (FOO_ACTIONS.has(action)) x();', 'if (action === "zz") x();', 'if (action !== "zz" && y) x();', 'if (action?.startsWith("room_")) x();', 'if (r.action !== null && A.has(r.action)) x();']) {
    assertEquals(oddDispatch(ok), [], "不該擋：" + ok);
  }
  const odd = dispatchSrcs.flatMap((f, i) => oddDispatch(f.code).map((m) => DISPATCH_FILES[i].path + "：" + m));
  assertEquals(odd, [], "分派寫法守門認不得，新動作會漏掉級別：" + odd.join("、"));
});

Deno.test("守門：index.ts 寫到的每個動作集合，成員全都要被收集到（收集規則少一個集合就紅）", () => {
  const all = dispatched();
  const names = new Set([...stripLineComments(indexSrc).matchAll(/\b([A-Z][A-Z0-9_]*_ACTIONS)\b/g)].map((m) => m[1]).filter((n) => n !== "WEB_ALLOWED_ACTIONS" && n !== "WEB_DENIED_ACTIONS"));
  assert(names.size >= 20, "index.ts 應該用到二十個以上的動作集合：" + names.size);
  const idx = dispatchSrcs[0].names;
  const lost: string[] = [];
  for (const n of names) {
    const v = idx.get(n);
    assert(v instanceof Set, n + " 不是集合");
    for (const a of v) if (!all.has(a)) lost.push(n + ":" + a);
  }
  assertEquals(lost, [], "這些集合的動作沒被收集到：" + lost.join("、"));
});

Deno.test("守門：分派的每個動作，都要在網頁的「放行」或「禁止」清單明列（新動作漏列就紅）", () => {
  const all = dispatched();
  assert(all.size > 120, "應該掃得到一百二十個以上的動作：" + all.size);
  const missing = [...all].filter((a) => !WEB_ALLOWED_ACTIONS.has(a) && !WEB_DENIED_ACTIONS.has(a));
  assertEquals(missing, [], "沒有明列放行或禁止：" + missing.join("、"));
});

Deno.test("守門：放行與禁止兩份清單不重疊；清單裡的動作名都真的存在（不留過期的名字）", () => {
  const both = [...WEB_ALLOWED_ACTIONS].filter((a) => WEB_DENIED_ACTIONS.has(a));
  assertEquals(both, []);
  const all = dispatched();
  const ghost = [...WEB_ALLOWED_ACTIONS, ...WEB_DENIED_ACTIONS].filter((a) => !all.has(a));
  assertEquals(ghost, [], "清單裡有不存在的動作：" + ghost.join("、"));
});

Deno.test("守門：每個分派的動作都有級別，而且只有一個；對照表裡沒有不存在的動作", () => {
  assertEquals(LEVEL_DUPES, [], "同一個動作列了兩個級別：" + LEVEL_DUPES.join("、"));
  const all = dispatched();
  const unlabeled = [...all].filter((a) => !LEVEL_OF.has(a));
  assertEquals(unlabeled, [], "沒標級別的動作：" + unlabeled.join("、"));
  const ghost = [...LEVEL_OF.keys()].filter((a) => !all.has(a));
  assertEquals(ghost, [], "對照表裡有不存在的動作：" + ghost.join("、"));
});

Deno.test("守門：放行清單只准 A、B、C 級（擁有者 2026-12-21 丁版，網頁不經手機允許）；D 級網頁永不提供、待定的第一版不放行", () => {
  const bad = [...WEB_ALLOWED_ACTIONS].filter((a) => !["A", "B", "C"].includes(LEVEL_OF.get(a) ?? "")).map((a) => a + "（" + (LEVEL_OF.get(a) ?? "沒標") + "）");
  assertEquals(bad, [], "這些是 D 級或待定，不能放進放行清單：" + bad.join("、"));
});

Deno.test("#4397 丁版：B、C 級每一個都在放行清單；D 與待定每一個都在禁止清單", () => {
  for (const lv of ["B", "C"] as const) {
    for (const a of WEB_ACTION_LEVELS[lv]) assert(WEB_ALLOWED_ACTIONS.has(a) && !WEB_DENIED_ACTIONS.has(a), `${a}（${lv}）要在放行清單`);
  }
  for (const lv of ["D", "待定"] as const) {
    for (const a of WEB_ACTION_LEVELS[lv]) assert(WEB_DENIED_ACTIONS.has(a) && !WEB_ALLOWED_ACTIONS.has(a), `${a}（${lv}）要在禁止清單`);
  }
});

Deno.test("守門：母單 2.3 點名的類別照名字擋，級別被改成 A 也會紅", () => {
  const MUST_D = /^(device_code_|node_|cloud_node_|cloud_channel|device_replace|device_key_|secret_|perm_req_|push_|acct_share_|asn_setup_|asn_update_|site_|fp_show_)|^(register|reissue|invite|leave|roster|report|report_get|jev_pair)$|_notice$/;
  const NOT_A = /^(term_req_|term_view_|launch|partner_op|partner_archive$|partner_usage_since$|acct_|web_key_|web_ledger_key$)|^(group_confirm_decide|group_ai_add|group_allow_others|group_invite_create)$/;
  const all = [...LEVEL_OF.keys()];
  const notD = all.filter((a) => MUST_D.test(a) && LEVEL_OF.get(a) !== "D");
  assertEquals(notD, [], "這些照母單是 D 級：" + notD.join("、"));
  const isA = all.filter((a) => NOT_A.test(a) && LEVEL_OF.get(a) === "A");
  assertEquals(isA, [], "這些照母單不能是 A 級：" + isA.join("、"));
  assert(all.filter((a) => MUST_D.test(a)).length > 60, "名字規則應該蓋到六十個以上的 D 級動作");
});

Deno.test("守門：級別對照照母單 2.3、2.4 的幾個關鍵動作", () => {
  const expect: Record<string, string> = {
    node_create: "D", register: "D", push_register: "D", secret_reply: "D", perm_req_decide: "D", attach_sweep: "D", account_flags: "D", group_upgrade: "D", room_create: "D", fp_show_request: "D",
    device_code_approve: "D", device_code_peek: "D", group_confirm_decide: "B", group_ai_add: "B", group_allow_others: "B", acct_switch: "B", launch: "B", partner_op: "B", term_req_decide: "B",
    term_view_start: "B", term_view_report: "C", group_invite_create: "C", web_key_publish: "B", web_ledger_key: "B",
    send: "A", attach_url: "A", group_create: "A", account_chat_pins: "A", account_projects: "A", tts: "A",
    set_name: "待定", account_settings: "A", account_name: "A", whoami: "A",
    web_logout: "A", web_logout_node: "A", web_logout_all: "A", device_web_sessions: "D", device_web_logout: "D", device_web_logout_all: "D",
  };
  for (const [a, lv] of Object.entries(expect)) assertEquals(LEVEL_OF.get(a), lv, a);
});

Deno.test("index.ts：網頁閘道在帳號動作、金鑰驗證之前；網頁憑證在網頁路線之外被擋；預檢在所有驗證之前", () => {
  const code = stripLineComments(indexSrc);
  const at = (s: string) => {
    const i = code.indexOf(s);
    assert(i >= 0, "找不到：" + s);
    return i;
  };
  assert(at("webPreflight(GATE_ORIGINS, req)") < at('action === "liff_login"'));
  assert(at('action === "liff_login"') < at("gateWebRequest("), "liff_login 是登入前的動作，在網頁閘道之前");
  assert(at("gateWebRequest(") < at("ACCOUNT_ACTIONS.has(action)) {\n    if (req.method"), "帳號動作要在網頁閘道之後");
  assert(at("gateWebRequest(") < at('action === "register"'));
  assert(at("gateWebRequest(") < at("const key = web ? null"), "金鑰驗證在網頁閘道之後");
  assert(code.includes("const me = nodes[0]"), "之後的動作都以 me 為準");
  assert(at("const me = nodes[0]") < at("DEVICE_WEB_ACTIONS.has(action)"), "設備頁的網頁登入管理要在金鑰驗過、知道是哪台之後");
  assert(at("webCredentialCheck(") < at("DEVICE_WEB_ACTIONS.has(action)"), "網頁憑證要先被擋下");
  assert(at("webCredentialCheck(") < at('action === "register"'), "網頁憑證的擋下要在第一個動作分支之前");
  assert(code.includes("withWebCors(GATE_ORIGINS, req, await handle(req, link))"), "回應補跨來源許可標頭");
  assert(code.includes("sessionId: sessionIdOfToken(token, u.id)"), "驗憑證時一併取 session_id");
  assert(code.includes("await readMembers(rpc, me, web !== null)"), "名單走共用讀法，告訴它是不是網頁");
  assert(!code.includes("irori_relay_"));
});

// ---- 新瀏覽器第一次登入：敲門鈴、推手機 ----
const MAIL = "22222222-2222-4222-8222-222222222222";
const PUSH_USER = "33333333-3333-4333-8333-333333333333";

function pushRig(opts: { recipient?: unknown; fcm?: boolean } = {}) {
  const rpcs: Call[] = [];
  const sentTokens: string[] = [];
  const rings: string[] = [];
  const pending: Promise<unknown>[] = [];
  const push = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "asn_relay_take_notice_push") return Promise.resolve({ data: { ok: true, push: true }, error: null });
      if (fn === "asn_relay_push_recipient_mail") return Promise.resolve({ data: opts.recipient ?? { user: PUSH_USER }, error: null });
      if (fn === "asn_relay_push_targets") return Promise.resolve({ data: { targets: [{ node: "phone1", token: "t".repeat(40) + ":APA91b" }] }, error: null });
      return Promise.resolve({ data: {}, error: null });
    },
    fcm: opts.fcm === false ? null : { send: (t: string) => { sentTokens.push(t); return Promise.resolve({ status: 200, invalid: false }); } },
  };
  const deps = { ring: (t: string) => { rings.push(t); return Promise.resolve(); }, push, background: (p: Promise<unknown>) => { pending.push(p); } };
  return { deps, rpcs, sentTokens, rings, settle: () => Promise.all(pending) };
}
const WEB_ME = { id: "w1", bell_topic: "relay-bell-w1", role: "member", tenant_id: "t-1" };

Deno.test("新瀏覽器第一次登入：敲門鈴，問資料庫要不要推，要推就以 owner_mail 類別、網頁節點與信件編號推到手機", async () => {
  const r = pushRig();
  await announceWebLogin(r.deps, { me: WEB_ME, notice: { notify: "sent", bell_topics: ["b1", "b2"], mail_id: MAIL } });
  await r.settle();
  assertEquals(r.rings, ["b1", "b2"]);
  assertEquals(r.rpcs[0], { fn: "asn_relay_take_notice_push", args: { p_node: "w1" } });
  assertEquals(r.rpcs[1], { fn: "asn_relay_push_recipient_mail", args: { p_node: "w1", p_message_id: MAIL } });
  assertEquals(r.rpcs[2], { fn: "asn_relay_push_targets", args: { p_user: PUSH_USER, p_kind: "owner_mail" } });
  assertEquals(r.sentTokens.length, 1, "手機收到推播");
});

Deno.test("新瀏覽器登入通知沒寄成功、沒有信件編號、或沒有新通知：不推手機（沒通知時連門鈴都不敲）", async () => {
  for (const notice of [
    { notify: "failed", bell_topics: [], mail_id: MAIL },
    { notify: "rate_limited", bell_topics: [], mail_id: MAIL },
    { notify: "sent", bell_topics: ["b1"], mail_id: null },
    null,
  ]) {
    const r = pushRig();
    await announceWebLogin(r.deps, { me: WEB_ME, notice });
    await r.settle();
    assertEquals([r.rpcs.length, r.sentTokens.length], [0, 0], JSON.stringify(notice));
    assertEquals(r.rings.length, notice ? notice.bell_topics.length : 0);
  }
});

Deno.test("沒設推播秘密（fcm 為 null）：安靜不推，不丟例外，門鈴照敲", async () => {
  const r = pushRig({ fcm: false });
  await announceWebLogin(r.deps, { me: WEB_ME, notice: { notify: "sent", bell_topics: ["b1"], mail_id: MAIL } });
  await r.settle();
  assertEquals([r.rings, r.rpcs.length, r.sentTokens.length], [["b1"], 0, 0]);
});

Deno.test("index.ts：網頁閘道通過後交給 announceWebLogin（background 用 signal.background），推播參數不經用戶端", () => {
  const code = stripLineComments(indexSrc);
  assert(code.includes("await announceWebLogin({ ring, push: { rpc: async (fn, args) => await db.rpc(fn, args), fcm }, background: signal.background }, web);"));
  assert(code.includes("if (w.notice) await announceWebLogin({ ring, push: { rpc: async (fn, args) => await db.rpc(fn, args), fcm }, background: signal.background }, { me: web.me, notice: w.notice });"), "重設 PIN 的通知走同一條路");
  const mod = stripLineComments(Deno.readTextFileSync(new URL("web_session.ts", import.meta.url)).replace(/\r\n/g, "\n"));
  assert(mod.includes('pushNoticeIfDue(deps.push, g.me.id, "owner_mail", n.mail_id)'), "類別 owner_mail、節點取自已驗過的登入記錄、信件編號取自資料庫回應");
  assertEquals(mod.includes("notifyPush("), false, "網頁登入通知推不推看資料庫取用結果");
});
