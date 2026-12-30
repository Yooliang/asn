import { assert, assertEquals } from "jsr:@std/assert@1";
import { LIFF_IP_MAX_PER_HOUR, LIFF_LINE_MAX_PER_5_MIN, type LiffDeps, handleLiffLogin, liffOrigins, SIGNUP_CONSENT_REQUIRED, SIGNUP_CONSENT_VERSION, verifyLineIdToken } from "./liff_login.ts";
import { gateWebRequest, registerWebLogin, webCorsHeaders, webOrigins, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS, webCredentialCheck, type WebDeps, type WebGate } from "./web_session.ts";

const LIFF = "https://liff.example.com";
const CHANNEL = "1234567890";
const LINE_A = "U" + "a".repeat(32);
const LINE_B = "U" + "b".repeat(32);
const TOKEN = "aaaaaaaa.bbbbbbbb.cccccccc";
const NOW = 1_800_000_000_000;
const ENV: Record<string, string> = { ASN_LIFF_ORIGINS: LIFF, ASN_LINE_LOGIN_CHANNEL_ID: CHANNEL };

interface RigOpts {
  env?: Record<string, string>;
  line?: Record<string, unknown> | "down" | "reject";
  lineStatus?: number;
  deleteFails?: boolean;
  bootFails?: boolean;
  followFails?: boolean;
  hitError?: "rate_limited" | "line_too_often";
  hitOnlyLine?: boolean;
  existing?: Record<string, { user_id: string; auth_email: string }>;
  exchangeFails?: boolean;
  bindWinner?: string;
}

function rig(o: RigOpts = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const created: { email: string; name: string | null }[] = [];
  const deleted: string[] = [];
  const logs: string[] = [];
  const store = { ...(o.existing ?? {}) };
  let seq = 0;
  const deps: LiffDeps = {
    env: (k) => (o.env ?? ENV)[k],
    rpc: (fn, args) => {
      calls.push({ fn, args });
      if (fn === "asn_relay_line_login_hit") return Promise.resolve({ data: o.hitError && (!o.hitOnlyLine || args.p_line_hash) ? { error: o.hitError } : { ok: true }, error: null });
      if (fn === "asn_relay_line_identity_find") return Promise.resolve({ data: store[args.p_line_user_id as string] ?? { user_id: null, auth_email: null }, error: null });
      if (fn === "asn_account_bootstrap") return Promise.resolve(o.bootFails ? { data: null, error: { code: "XX000" } } : { data: { ok: true }, error: null });
      if (fn === "asn_relay_line_name_follow") return Promise.resolve(o.followFails ? { data: null, error: { code: "42883" } } : { data: { changed: true }, error: null });
      if (fn === "asn_relay_line_identity_bind") {
        const user_id = o.bindWinner ?? (args.p_user_id as string);
        store[args.p_line_user_id as string] = { user_id, auth_email: args.p_auth_email as string };
        return Promise.resolve({ data: { user_id, auth_email: args.p_auth_email, created: user_id === args.p_user_id }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
    fetch: (_url, init) => {
      const sent = new URLSearchParams(init.body);
      const base = { iss: "https://access.line.me", sub: LINE_A, aud: CHANNEL, exp: NOW / 1000 + 600, name: "小明" };
      if (o.line === "down") return Promise.reject(new Error("net"));
      if (o.line === "reject") return Promise.resolve({ ok: false, status: o.lineStatus ?? 400, json: () => Promise.resolve({ error: "invalid_request" }) });
      assertEquals([sent.get("id_token"), sent.get("client_id")], [TOKEN, CHANNEL]);
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ...base, ...((o.line ?? {}) as Record<string, unknown>) }) });
    },
    sha256Hex: (s) => Promise.resolve(("h:" + s).padEnd(64, "0").slice(0, 64).replace(/[^0-9a-f]/g, "a")),
    randomHex: () => "r".repeat(8) + String(++seq).padStart(24, "0"),
    now: () => NOW,
    auth: {
      createUser: (a) => { created.push(a); return Promise.resolve("00000000-0000-4000-8000-00000000000" + created.length); },
      deleteUser: (id) => { deleted.push(id); return o.deleteFails ? Promise.reject(new Error("deleteUser")) : Promise.resolve(); },
      generateTokenHash: (email) => Promise.resolve("hash-of-" + email),
      exchange: (h) => Promise.resolve(o.exchangeFails ? null : { access_token: "acc:" + h, refresh_token: "ref:" + h, expires_in: 3600, expires_at: 1 }),
    },
  };
  const origError = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  const done = () => { console.error = origError; };
  return { deps, calls, created, deleted, logs, done };
}
const DEVICE = "d".repeat(32);
const REGISTERED: WebGate = { kind: "web", me: { id: "w1", bell_topic: "b", role: "member", tenant_id: "t-1" }, user: { id: "u", email: null, name: null, sessionId: null }, sessionId: "s", notice: null };
const req = (extra: Partial<{ origin: string | null; body: unknown; device: string | null; register: (t: string) => Promise<WebGate> }> = {}) => ({ origin: LIFF, ip: "1.2.3.4", device: DEVICE, body: { id_token: TOKEN, consent: SIGNUP_CONSENT_VERSION }, register: () => Promise.resolve(REGISTERED), ...extra });

Deno.test("#4386 第一次登入：建帳號與租戶、記下 LINE 身分、換出正式登入憑證；帳號鍵是隨機值、不含 LINE 代號", async () => {
  const r = rig();
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals(out.status, 200);
  assertEquals(r.created.length, 1);
  assert(/^line-r{8}\d{24}@line\.invalid$/.test(r.created[0].email), r.created[0].email);
  assert(!r.created[0].email.includes(LINE_A.slice(1, 9)));
  assertEquals(r.created[0].name, "小明");
  const boot = r.calls.find((c) => c.fn === "asn_account_bootstrap");
  assertEquals(Object.values(boot?.args ?? {}), ["00000000-0000-4000-8000-000000000001", null, "小明"]);
  assertEquals(r.calls.find((c) => c.fn === "asn_relay_line_identity_bind")?.args.p_auth_email, r.created[0].email);
  assertEquals(out.body.access_token, "acc:hash-of-" + r.created[0].email);
  assertEquals(out.body.user_id, "00000000-0000-4000-8000-000000000001");
});

Deno.test("#4386 同一個 LINE 帳號再登入：回同一個帳號、不再建；兩個不同的 LINE 帳號各建各的", async () => {
  const r = rig({ existing: { [LINE_A]: { user_id: "11111111-1111-4111-8111-111111111111", auth_email: "line-old@line.invalid" } } });
  const again = await handleLiffLogin(r.deps, req());
  assertEquals([again.status, again.body.user_id, r.created.length], [200, "11111111-1111-4111-8111-111111111111", 0]);
  assertEquals(again.body.access_token, "acc:hash-of-line-old@line.invalid");
  const other = rig({ line: { sub: LINE_B }, existing: { [LINE_A]: { user_id: "11111111-1111-4111-8111-111111111111", auth_email: "line-old@line.invalid" } } });
  const b = await handleLiffLogin(other.deps, req());
  r.done();
  other.done();
  assertEquals([b.status, other.created.length], [200, 1]);
  assert(b.body.user_id !== "11111111-1111-4111-8111-111111111111");
});

Deno.test("#4386 同時第一次登入搶輸：多建的那個帳號刪掉，回先到的帳號", async () => {
  const r = rig({ bindWinner: "22222222-2222-4222-8222-222222222222" });
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals([out.status, out.body.user_id, r.deleted], [200, "22222222-2222-4222-8222-222222222222", ["00000000-0000-4000-8000-000000000001"]]);
});

Deno.test("#4386 LINE 說無效、對象不對、發行者不對、過期、代號格式不對：登不進來，也不建帳號", async () => {
  for (const line of [{ aud: "9999" }, { iss: "https://evil.example" }, { exp: NOW / 1000 - 1 }, { sub: "不是代號" }, "reject"] as const) {
    const r = rig({ line });
    const out = await handleLiffLogin(r.deps, req());
    r.done();
    assertEquals([out.status, out.body.error, r.created.length], [401, "unauthorized", 0], JSON.stringify(line));
    assertEquals(r.calls.filter((c) => c.fn === "asn_account_bootstrap" || c.fn === "asn_relay_line_identity_bind").length, 0);
  }
  const down = rig({ line: "down" });
  assertEquals((await handleLiffLogin(down.deps, req())).status, 503);
  down.done();
});

Deno.test("#4386 限流：每個來源與每位 LINE 使用者各一個上限，超過回固定錯誤、不建帳號", async () => {
  assert(LIFF_IP_MAX_PER_HOUR >= LIFF_LINE_MAX_PER_5_MIN);
  const r = rig({ hitError: "rate_limited" });
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals([out.status, out.body, r.created.length], [429, { error: "rate_limited" }, 0]);
  const perLine = rig({ hitError: "rate_limited", hitOnlyLine: true });
  const lineOut = await handleLiffLogin(perLine.deps, req());
  perLine.done();
  assertEquals([lineOut.status, perLine.created.length, perLine.calls.filter((c) => c.fn === "asn_relay_line_login_hit").length], [429, 0, 2]);
  const hit = r.calls[0];
  assertEquals([hit.fn, hit.args.p_line_hash, hit.args.p_ip_max, hit.args.p_line_max], ["asn_relay_line_login_hit", null, LIFF_IP_MAX_PER_HOUR, LIFF_LINE_MAX_PER_5_MIN]);
});

Deno.test("#7802 同一位 LINE 使用者開得太頻繁：回自己的錯誤代碼、不登入；IP 超過的還是原本的代碼", async () => {
  for (const code of ["line_too_often", "rate_limited"] as const) {
    const r = rig({ hitError: code, hitOnlyLine: true });
    const out = await handleLiffLogin(r.deps, req());
    r.done();
    assertEquals([out.status, out.body, r.created.length], [429, { error: code }, 0]);
  }
  assertEquals(LIFF_LINE_MAX_PER_5_MIN, 10);
});

Deno.test("#4386 入口預設關：來源清單或頻道代號少一個就拒絕；只認清單裡的來源，網頁來源與其他來源不收", async () => {
  assertEquals(liffOrigins((k) => ({ ASN_LIFF_ORIGINS: LIFF } as Record<string, string>)[k]), []);
  assertEquals(liffOrigins((k) => ({ ASN_LINE_LOGIN_CHANNEL_ID: CHANNEL } as Record<string, string>)[k]), []);
  assertEquals(liffOrigins((k) => ENV[k]), [LIFF]);
  for (const env of [{}, { ASN_LIFF_ORIGINS: LIFF }, { ASN_LINE_LOGIN_CHANNEL_ID: CHANNEL }] as Record<string, string>[]) {
    const r = rig({ env });
    assertEquals((await handleLiffLogin(r.deps, req())).status, 403);
    assertEquals(r.calls.length, 0);
    r.done();
  }
  for (const origin of [null, "https://web.example.com", "https://liff.example.com.evil.test", "http://liff.example.com"]) {
    const r = rig({ env: { ...ENV, ASN_WEB_ORIGINS: "https://web.example.com" } });
    assertEquals((await handleLiffLogin(r.deps, req({ origin }))).status, 403, String(origin));
    assertEquals(r.calls.length, 0);
    r.done();
  }
});

Deno.test("#4386 壞請求：沒有或格式不對的 ID token 回 400，不打 LINE、不打資料庫", async () => {
  for (const body of [null, {}, { id_token: 5 }, { id_token: "x" }, { id_token: "a b c" }]) {
    const r = rig();
    assertEquals((await handleLiffLogin(r.deps, req({ body }))).status, 400);
    assertEquals(r.calls.length, 0);
    r.done();
  }
});

Deno.test("#4386 建帳號失敗、記身分失敗、換憑證失敗：回固定的 500，沒有留下半個帳號", async () => {
  const bad = rig({ exchangeFails: true });
  assertEquals((await handleLiffLogin(bad.deps, req())).body, { error: "internal" });
  bad.done();
  const noUser = rig();
  noUser.deps.auth.createUser = () => Promise.resolve(null);
  assertEquals((await handleLiffLogin(noUser.deps, req())).status, 500);
  assertEquals(noUser.calls.filter((c) => c.fn === "asn_account_bootstrap").length, 0);
  noUser.done();
  const noBind = rig();
  const orig = noBind.deps.rpc;
  noBind.deps.rpc = (fn, args) => fn === "asn_relay_line_identity_bind" ? Promise.resolve({ data: null, error: { message: "x" } }) : orig(fn, args);
  assertEquals((await handleLiffLogin(noBind.deps, req())).status, 500);
  assertEquals(noBind.deleted.length, 1);
  noBind.done();
});

Deno.test("#4386 記錄與錯誤回應不含 ID token、登入憑證、LINE 代號", async () => {
  const outs: string[] = [];
  for (const o of [{}, { exchangeFails: true }, { line: "reject" as const }, { hitError: "rate_limited" as const }]) {
    const r = rig(o);
    const res = await handleLiffLogin(r.deps, req());
    r.done();
    outs.push(JSON.stringify(res.status === 200 ? { error: "none" } : res.body), ...r.logs);
  }
  for (const text of outs) {
    for (const secret of [TOKEN, LINE_A, "acc:", "ref:"]) assert(!text.includes(secret), secret + " 出現在：" + text);
  }
  const src = Deno.readTextFileSync(new URL("liff_login.ts", import.meta.url));
  assertEquals((src.match(/console\.(error|log|warn|info)\(([^)]*)\)/g) ?? []).filter((l) => !/^console\.(error|log|warn|info)\("liff_login [A-Za-z]+"\)$/.test(l)), []);
});

Deno.test("#4386 驗 LINE ID token：送的是同一個頻道代號；成功回 sub 與名稱", async () => {
  const r = rig();
  const p = await verifyLineIdToken(r.deps, TOKEN, CHANNEL);
  r.done();
  assertEquals(p, { sub: LINE_A, name: "小明" });
});

Deno.test("#4386 liff_login 明列進網頁禁止清單、不在放行清單；index.ts 在網頁閘道之前處理它", () => {
  assert(WEB_DENIED_ACTIONS.has("liff_login") && !WEB_ALLOWED_ACTIONS.has("liff_login"));
});

const NODE = { id: "w1", bell_topic: "relay-bell-w1", role: "member", tenant_id: "t-1" };
const SID = "11111111-1111-4111-8111-111111111111";

function webRig(sessionIdOfAccess: (t: string) => string | null) {
  const web = new Set<string>();
  const deps: WebDeps = {
    origins: [LIFF],
    verifyJwt: (t) => Promise.resolve(t.startsWith("acc.") ? { id: "00000000-0000-4000-8000-000000000001", email: null, name: null, sessionId: sessionIdOfAccess(t) } : null),
    sha256Hex: (s) => Promise.resolve("h(" + s + ")"),
    rpc: (fn, args) => {
      if (fn === "asn_relay_web_touch") { web.add(String(args.p_session)); return Promise.resolve({ data: { node: NODE, created: true }, error: null }); }
      if (fn === "asn_relay_web_session_is_web") return Promise.resolve({ data: web.has(String(args.p_session)), error: null });
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { deps, web };
}

Deno.test("#4386 剛發出的 LIFF 憑證：發出時就記成網頁登入，不帶網頁標頭打帳號動作也被認出是網頁", async () => {
  const r = rig();
  r.deps.auth.exchange = () => Promise.resolve({ access_token: "acc.token.issued-0123456789abcdef", refresh_token: "r", expires_in: 3600, expires_at: 1 });
  const w = webRig(() => SID);
  const register = (token: string) => registerWebLogin(w.deps, { origin: LIFF, device: DEVICE, userAgent: "ua", token });
  const out = await handleLiffLogin(r.deps, req({ register }));
  r.done();
  assertEquals(out.status, 200);
  assertEquals(await webCredentialCheck(w.deps, [String(out.body.access_token)], new Map()), "web");
  assertEquals([...w.web], [SID]);
});

Deno.test("#4386 沒有記成網頁登入的憑證（空窗）會被當一般登入放行：證明上面那條測試鎖的是這個空窗", async () => {
  const w = webRig(() => SID);
  assertEquals(await webCredentialCheck(w.deps, ["acc.token.xxxxxxxxxxxxxxxxxxxx"], new Map()), "no");
});

Deno.test("#4386 記網頁登入失敗：回 500、不交出任何登入憑證；網頁標頭缺或格式不對：400 且不建帳號", async () => {
  const r = rig();
  const bad = await handleLiffLogin(r.deps, req({ register: () => Promise.resolve({ kind: "none" }) }));
  assertEquals(bad.status, 500);
  assert(!("access_token" in bad.body) && !("refresh_token" in bad.body));
  const r2 = rig();
  for (const device of [null, "", "short", "x".repeat(65), "bad device bad device bad device"]) {
    assertEquals((await handleLiffLogin(r2.deps, req({ device }))).status, 400, String(device));
  }
  r.done();
  r2.done();
  assertEquals(r2.created.length, 0);
});

Deno.test("#4386 記網頁登入在換出憑證之後、回應之前；憑證與網頁標頭帶給閘道，原樣不改", async () => {
  const r = rig();
  const seen: string[] = [];
  const out = await handleLiffLogin(r.deps, req({ register: (t) => { seen.push(t); return Promise.resolve(REGISTERED); } }));
  r.done();
  assertEquals(seen, [out.body.access_token]);
  const w = webRig(() => SID);
  const g = await gateWebRequest(w.deps, { action: "whoami", origin: LIFF, hasKey: false, device: DEVICE, userHeader: "Bearer acc.token.zzzzzzzzzzzzzzzzzzzz", userAgent: "ua" });
  assertEquals(g.kind, "web");
});

Deno.test("#4386 LINE 回 5xx 或 429：503 line_unavailable；回 4xx：401；不建帳號", async () => {
  for (const [status, want] of [[500, 503], [502, 503], [503, 503], [429, 503], [400, 401], [401, 401]] as const) {
    const r = rig({ line: "reject", lineStatus: status });
    const out = await handleLiffLogin(r.deps, req());
    r.done();
    assertEquals([out.status, r.created.length], [want, 0], String(status));
  }
});

Deno.test("#4386 順序：建身分帳號、記身分、最後才補租戶；補租戶用的是記下來的那個帳號", async () => {
  const r = rig();
  await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals(r.calls.map((c) => c.fn).filter((f) => f === "asn_relay_line_identity_bind" || f === "asn_account_bootstrap"), ["asn_relay_line_identity_bind", "asn_account_bootstrap"]);
  const lost = rig({ bindWinner: "22222222-2222-4222-8222-222222222222" });
  await handleLiffLogin(lost.deps, req());
  lost.done();
  assertEquals(lost.calls.find((c) => c.fn === "asn_account_bootstrap")?.args.p_user, "22222222-2222-4222-8222-222222222222");
  assertEquals(lost.calls.filter((c) => c.fn === "asn_account_bootstrap").length, 1);
});

Deno.test("#4386 記身分失敗：不補租戶、刪掉剛建的帳號；搶輸：只補贏家的租戶，輸的那個不會有租戶", async () => {
  const r = rig();
  const orig = r.deps.rpc;
  r.deps.rpc = (fn, args) => fn === "asn_relay_line_identity_bind" ? Promise.resolve({ data: null, error: { code: "XX000" } }) : orig(fn, args);
  assertEquals((await handleLiffLogin(r.deps, req())).status, 500);
  r.done();
  assertEquals(r.calls.filter((c) => c.fn === "asn_account_bootstrap").length, 0);
  assertEquals(r.deleted.length, 1);
});

Deno.test("#4386 已有身分的人每次登入都補一次租戶（冪等），上次補失敗的會自己補好", async () => {
  const r = rig({ existing: { [LINE_A]: { user_id: "11111111-1111-4111-8111-111111111111", auth_email: "line-x@line.invalid" } } });
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals(out.status, 200);
  assertEquals(r.calls.find((c) => c.fn === "asn_account_bootstrap")?.args.p_user, "11111111-1111-4111-8111-111111111111");
  assertEquals(r.created.length, 0);
});

Deno.test("#4386 補租戶失敗：500、不刪帳號（身分已記，下次登入再補）、不交憑證", async () => {
  const r = rig({ bootFails: true });
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals([out.status, "access_token" in out.body, r.deleted.length], [500, false, 0]);
});

Deno.test("#4386 刪帳號失敗不吞掉：記一行（不含帳號、不含憑證），這次登入照常成功", async () => {
  const r = rig({ bindWinner: "22222222-2222-4222-8222-222222222222", deleteFails: true });
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals(out.status, 200);
  assert(r.logs.some((l) => l === "liff_login deleteUser"), r.logs.join("|"));
  for (const l of r.logs) assert(!l.includes("00000000-0000") && !l.includes("@line.invalid"), l);
});

Deno.test("#4386 資料庫呼叫失敗只記函式名與錯誤碼，不記錯誤內容", async () => {
  const r = rig();
  const orig = r.deps.rpc;
  r.deps.rpc = (fn, args) => fn === "asn_relay_line_identity_find" ? Promise.resolve({ data: null, error: { code: "XX000", message: "SECRET-BODY" } }) : orig(fn, args);
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals(out.status, 500);
  assert(r.logs.some((l) => l.includes("asn_relay_line_identity_find") && l.includes("XX000")), r.logs.join("|"));
  assert(!r.logs.join("|").includes("SECRET-BODY"));
});

const WEB = "https://app.example.com";
const TOK = "acc.token.issued-0123456789abcdef";
const gateInfo = (origin: string, action: string) => ({ action, origin, hasKey: false, device: DEVICE, userHeader: "Bearer " + TOK, userAgent: "ua" });

Deno.test("#4386 LIFF 來源打帳號動作：每個動作的結果都跟網頁版一樣（放行清單照放、禁止清單一律拒）", async () => {
  const liff = { ...webRig(() => SID).deps, pin: true };
  const web = { ...webRig(() => SID).deps, origins: [WEB], pin: true };
  const actions = [...WEB_ALLOWED_ACTIONS, ...WEB_DENIED_ACTIONS, "沒有這個動作"];
  assert(actions.length > 20);
  for (const a of actions) {
    const x = await gateWebRequest(liff, gateInfo(LIFF, a));
    const y = await gateWebRequest(web, gateInfo(WEB, a));
    assertEquals(x.kind, y.kind, a);
    if (x.kind === "reply" && y.kind === "reply") assertEquals([x.status, x.body], [y.status, y.body], a);
    if (WEB_DENIED_ACTIONS.has(a)) assertEquals(x.kind, "reply", a);
    if (WEB_ALLOWED_ACTIONS.has(a)) assertEquals(x.kind, "web", a);
  }
});

Deno.test("#4386 LIFF 登入記成網頁登入後，被登出（後台回已登出）的憑證馬上打不進來", async () => {
  const w = webRig(() => SID);
  assertEquals((await gateWebRequest(w.deps, gateInfo(LIFF, "whoami"))).kind, "web");
  const out = { ...w.deps, rpc: (fn: string, a: Record<string, unknown>) => fn === "asn_relay_web_touch" ? Promise.resolve({ data: { error: "signed_out" }, error: null }) : w.deps.rpc(fn, a) };
  const gate = await gateWebRequest(out, gateInfo(LIFF, "whoami"));
  assertEquals(gate.kind === "reply" ? gate.status : gate.kind, 401);
  const touch = (await Promise.all([registerWebLogin(w.deps, { origin: LIFF, device: DEVICE, userAgent: "ua", token: TOK })]))[0];
  assertEquals(touch.kind, "web");
});

Deno.test("#4386 沒設 ASN_LIFF_ORIGINS：LIFF 來源的預檢和跨來源標頭都不給，登入也回 403；設了才給", async () => {
  const none = (k: string) => (k === "ASN_WEB_ORIGINS" ? WEB : undefined);
  const withLiff = (k: string) => (k === "ASN_WEB_ORIGINS" ? WEB : k === "ASN_LIFF_ORIGINS" ? LIFF : k === "ASN_LINE_LOGIN_CHANNEL_ID" ? CHANNEL : undefined);
  const gateNone = [...webOrigins(none), ...liffOrigins(none)];
  const gateSet = [...webOrigins(withLiff), ...liffOrigins(withLiff)];
  assertEquals(webCorsHeaders(gateNone, LIFF), null);
  assertEquals(webCorsHeaders(gateNone, WEB) !== null, true);
  assertEquals(webCorsHeaders(gateSet, LIFF) !== null, true);
  const r = rig();
  r.deps.env = (k) => (k === "ASN_LINE_LOGIN_CHANNEL_ID" ? CHANNEL : undefined);
  assertEquals((await handleLiffLogin(r.deps, req())).status, 403);
  r.done();
});

const OLD_USER = { [LINE_A]: { user_id: "11111111-1111-4111-8111-111111111111", auth_email: "line-old@line.invalid" } };
const neverCreated = (r: ReturnType<typeof rig>) =>
  assertEquals([r.created.length, r.calls.filter((c) => c.fn === "asn_relay_line_identity_bind" || c.fn === "asn_account_bootstrap").length], [0, 0]);

Deno.test("#4409 還沒有帳號、沒帶同意：回 409 signup_consent_required，不建帳號、不記身分、不補租戶、不交憑證", async () => {
  const r = rig();
  let registered = 0;
  const out = await handleLiffLogin(r.deps, req({ body: { id_token: TOKEN }, register: () => { registered++; return Promise.resolve(REGISTERED); } }));
  r.done();
  assertEquals([out.status, out.body], [409, { error: SIGNUP_CONSENT_REQUIRED }]);
  neverCreated(r);
  assertEquals(registered, 0);
});

Deno.test("#4409 還沒有帳號、同意版本不是現行這版（舊版、空字串、亂填）：一樣不建帳號；同意不是字串回 400", async () => {
  for (const consent of ["4409-v0", "", "yes", SIGNUP_CONSENT_VERSION + " "]) {
    const r = rig();
    const out = await handleLiffLogin(r.deps, req({ body: { id_token: TOKEN, consent } }));
    r.done();
    assertEquals([out.status, out.body.error], [409, SIGNUP_CONSENT_REQUIRED], JSON.stringify(consent));
    neverCreated(r);
  }
  for (const consent of [true, 1, null, { v: SIGNUP_CONSENT_VERSION }, [SIGNUP_CONSENT_VERSION]]) {
    const r = rig();
    const out = await handleLiffLogin(r.deps, req({ body: { id_token: TOKEN, consent } }));
    r.done();
    assertEquals([out.status, r.calls.length], [400, 0], JSON.stringify(consent));
  }
});

Deno.test("#4409 帶了現行同意版本：建帳號，記身分時一併送同意版本給資料庫記下", async () => {
  const r = rig();
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals([out.status, r.created.length], [200, 1]);
  const bind = r.calls.find((c) => c.fn === "asn_relay_line_identity_bind");
  assertEquals(bind?.args.p_consent_version, SIGNUP_CONSENT_VERSION);
  assert(/^[A-Za-z0-9._-]{1,32}$/.test(SIGNUP_CONSENT_VERSION));
});

Deno.test("#4409 已經有帳號：沒帶同意照舊登入，不問同意、不重記身分", async () => {
  const r = rig({ existing: { ...OLD_USER } });
  const out = await handleLiffLogin(r.deps, req({ body: { id_token: TOKEN } }));
  r.done();
  assertEquals([out.status, out.body.user_id, r.created.length], [200, "11111111-1111-4111-8111-111111111111", 0]);
  assertEquals(r.calls.filter((c) => c.fn === "asn_relay_line_identity_bind").length, 0);
});

Deno.test("#4409 沒同意也照樣先驗 LINE、照樣算限流：LINE 說無效時回 401 而不是要同意", async () => {
  const bad = rig({ line: "reject" });
  assertEquals((await handleLiffLogin(bad.deps, req({ body: { id_token: TOKEN } }))).status, 401);
  bad.done();
  const r = rig();
  await handleLiffLogin(r.deps, req({ body: { id_token: TOKEN } }));
  r.done();
  assertEquals(r.calls.filter((c) => c.fn === "asn_relay_line_login_hit").length, 2);
});

Deno.test("#8152 每次登入都把這次的 LINE 名字送去比對，第一次登入排在建租戶後面；送的是整理過的名字", async () => {
  for (const [line, want] of [["新名字", "新名字"], [" 小\u0007美 ", "小美"], ["長".repeat(50), "長".repeat(40)], ["😀🎉", "😀🎉"]]) {
    for (const existing of [{ ...OLD_USER }, undefined]) {
      const r = rig({ existing, line: { name: line } });
      const out = await handleLiffLogin(r.deps, req());
      r.done();
      assertEquals(out.status, 200);
      const order = r.calls.map((c) => c.fn).filter((f) => f === "asn_account_bootstrap" || f === "asn_relay_line_name_follow");
      assertEquals(order, ["asn_account_bootstrap", "asn_relay_line_name_follow"]);
      assertEquals(r.calls.find((c) => c.fn === "asn_relay_line_name_follow")?.args, { p_user_id: out.body.user_id, p_line_name: want });
    }
  }
});

Deno.test("#8152 LINE 沒給名字、名字是空的、是系統保留的名字：不送，原本的名字不動", async () => {
  for (const name of [undefined, null, "", "  ", "收發室"]) {
    const r = rig({ existing: { ...OLD_USER }, line: { name } });
    const out = await handleLiffLogin(r.deps, req());
    r.done();
    assertEquals([out.status, r.calls.filter((c) => c.fn === "asn_relay_line_name_follow").length], [200, 0], String(name));
  }
});

Deno.test("#8152 換名字這一步失敗：照樣登入，log 只記函式名與代碼，不記名字", async () => {
  const r = rig({ existing: { ...OLD_USER }, followFails: true });
  const out = await handleLiffLogin(r.deps, req());
  r.done();
  assertEquals([out.status, r.logs], [200, ["asn_relay_line_name_follow 42883"]]);
});

Deno.test("#8458 看門不讓登入時說得出原因：帳號停用、登入的地方太多原樣帶回；其他的都算後台出錯，不說成 LINE 登入無效；一律不交出憑證", async () => {
  const cases: [Record<string, unknown> | null, number, string][] = [
    [{ error: "tenant_inactive" }, 403, "tenant_inactive"],
    [{ error: "too_many", ended: { tenant: "t-1", nodes: ["w9"] } }, 429, "web_full"],
    [{ error: "signed_out" }, 500, "internal"],
    [{ error: "internal" }, 500, "internal"],
    [null, 500, "internal"],
  ];
  for (const [touch, status, error] of cases) {
    const r = rig({ existing: OLD_USER });
    r.deps.auth.exchange = () => Promise.resolve({ access_token: "acc.token.issued-0123456789abcdef", refresh_token: "r", expires_in: 3600, expires_at: 1 });
    const w = webRig(() => SID);
    const deps = { ...w.deps, rpc: (fn: string, a: Record<string, unknown>) => fn === "asn_relay_web_touch" ? Promise.resolve({ data: touch, error: null }) : w.deps.rpc(fn, a) };
    const out = await handleLiffLogin(r.deps, req({ register: (token) => registerWebLogin(deps, { origin: LIFF, device: DEVICE, userAgent: "ua", token }) }));
    r.done();
    assertEquals([out.status, out.body], [status, { error }], JSON.stringify(touch));
    assertEquals(r.deleted, [], "帳號留著");
  }
});
