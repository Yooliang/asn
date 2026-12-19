import { assertEquals, assertFalse } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handlePermReqAction, parseCreate, PERM_REQ_ACTIONS, PERM_REQ_SIGNED_ACTIONS, type PermReqDeps } from "./perm_request.ts";
import { WEB_DENIED_ACTIONS } from "./web_session.ts";

const H = "a".repeat(64);
const ID = "11111111-2222-3333-4444-555555555555";
const USER = "99999999-2222-3333-4444-555555555555";
const URL_OK = "https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz";
const PUB = "A".repeat(43);
const CIPHER = "B".repeat(120);
const me = { id: "wrk9b2" };
const base = { window_name: "小甲", prompt_text: "等你貼授權碼", complete: true, options: [], hash: H };
const code = { ...base, ask_kind: "login_code", login_url: URL_OK, req_pub: PUB };

const mk = (reply: Record<string, unknown> = {}, error: unknown = null) => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rung: { topic: string; payload?: Record<string, unknown> }[] = [];
  const deps: PermReqDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error }); },
    ring: (topic, payload) => { rung.push({ topic, payload }); return Promise.resolve(); },
  };
  return { deps, calls, rung };
};

const capture = async (f: () => Promise<unknown>) => {
  const orig = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  try {
    await f();
  } finally {
    console.error = orig;
  }
  return logged;
};

Deno.test("建立 login_code：收網址與公鑰，其餘欄位照舊", () => {
  const c = parseCreate(code);
  assertEquals(c?.ask_kind, "login_code");
  assertEquals(c?.login_url, URL_OK);
  assertEquals(c?.req_pub, PUB);
  for (const u of ["https://claude.com/cai/oauth/authorize?code=true", "https://claude.ai:443/oauth/authorize", "https://console.anthropic.com/oauth/authorize#x"]) {
    assertEquals(parseCreate({ ...code, login_url: u })?.login_url, u, u);
  }
});

Deno.test("建立 login_code：網址不是官方網域、路徑不對、公鑰格式不對、缺任何一個，一律拒絕", () => {
  const bads = [
    { login_url: "https://evil.example/oauth/authorize?x=1" }, { login_url: "https://claude.ai.evil.example/oauth/authorize" }, { login_url: "https://claude.ai@evil.example/oauth/authorize" },
    { login_url: "https://claude.ai/login" }, { login_url: "https://claude.ai/oauth/authorizeX" }, { login_url: "https://claude.ai/oauth/authorize/../../x" }, { login_url: "https://claude.ai/oauth/authorize/%2e%2e/x" }, { login_url: "https://claude.ai/oauth/authorize/./x" }, { login_url: "http://claude.ai/oauth/authorize" }, { login_url: "https://claude.ai/oauth/authorize?a b" },
    { login_url: "https://claude.ai/oauth/authorize?" + "a".repeat(2100) }, { login_url: 5 }, { login_url: undefined }, { req_pub: undefined }, { req_pub: "A".repeat(42) }, { req_pub: "A".repeat(44) }, { req_pub: "A".repeat(42) + "!" }, { req_pub: 7 },
  ];
  for (const b of bads) assertEquals(parseCreate({ ...code, ...b } as never), null, JSON.stringify(b).slice(0, 90));
});

Deno.test("建立：只有 login_code 收網址與公鑰，其他種類或沒有種類給了就拒絕；舊格式不受影響", () => {
  for (const kind of ["window", "login", undefined]) {
    const k = kind ? { ask_kind: kind } : {};
    assertEquals(parseCreate({ ...base, ...k, login_url: URL_OK }), null, String(kind));
    assertEquals(parseCreate({ ...base, ...k, req_pub: PUB }), null, String(kind));
  }
  const win = parseCreate({ ...base, ask_kind: "window" });
  assertEquals(win?.ask_kind, "window");
  assertEquals("login_url" in (win ?? {}), false);
  assertEquals("req_pub" in (win ?? {}), false);
});

Deno.test("建立 login_code：網址與公鑰轉給資料庫，回應與門鈴都不帶內容", async () => {
  const m = mk({ id: ID, expires_at: "t", bell_topics: ["p1"], gated: true });
  const r = await handlePermReqAction(m.deps, me, "perm_req_create", code, null);
  assertEquals(r, { status: 200, body: { id: ID, expires_at: "t" } });
  assertEquals(m.calls[0].args.p_ask_kind, "login_code");
  assertEquals(m.calls[0].args.p_login_url, URL_OK);
  assertEquals(m.calls[0].args.p_req_pub, PUB);
  assertEquals(m.rung, [{ topic: "p1", payload: undefined }]);
});

Deno.test("建立：舊種類送給資料庫的參數沒有網址與公鑰兩個鍵", async () => {
  const m = mk({ id: ID, expires_at: "t", bell_topics: [] });
  await handlePermReqAction(m.deps, me, "perm_req_create", { ...base, options: [{ n: 1, label: "Yes" }] }, null);
  assertEquals("p_login_url" in m.calls[0].args, false);
  assertEquals("p_req_pub" in m.calls[0].args, false);
});

Deno.test("回覆：沒簽章 403，也不碰資料庫；壞格式 400；密文不對 400 bad_cipher", async () => {
  const m = mk();
  assertEquals((await handlePermReqAction(m.deps, me, "perm_req_reply", { id: ID, hash: H, cipher: CIPHER }, null)).status, 403);
  assertEquals(m.calls.length, 0);
  for (const bad of [{ id: "x", hash: H, cipher: CIPHER }, { id: ID, hash: "abc", cipher: CIPHER }, { hash: H, cipher: CIPHER }, { id: ID, cipher: CIPHER }]) {
    assertEquals((await handlePermReqAction(m.deps, me, "perm_req_reply", bad, USER)).status, 400, JSON.stringify(bad));
  }
  for (const cipher of ["B".repeat(99), "B".repeat(2049), "B".repeat(119) + "+", 5, undefined, ""]) {
    const r = await handlePermReqAction(m.deps, me, "perm_req_reply", { id: ID, hash: H, cipher }, USER);
    assertEquals(r.status, 400);
    assertEquals(r.body.error, "bad_cipher");
  }
  assertEquals(m.calls.length, 0);
});

Deno.test("回覆：轉給資料庫、敲擁有者那台電腦的門鈴（只帶種類）、回應沒有密文", async () => {
  const m = mk({ ok: true, status: "decided", bell_topic: "bell-w" });
  const r = await handlePermReqAction(m.deps, me, "perm_req_reply", { id: ID, hash: H, cipher: CIPHER, extra: "x" }, USER);
  assertEquals(r, { status: 200, body: { ok: true, status: "decided" } });
  assertEquals(m.calls[0], { fn: "asn_relay_perm_req_reply", args: { p_actor: me.id, p_signed_user: USER, p_id: ID, p_hash: H, p_cipher: CIPHER } });
  assertEquals(m.rung, [{ topic: "bell-w", payload: { kind: "perm_req" } }]);
  assertFalse(JSON.stringify(r).includes(CIPHER));
});

Deno.test("回覆：資料庫的錯誤碼照轉（已回覆 409、雜湊不符 409、不是你的 403、找不到 404）", async () => {
  const want: Record<string, number> = { already_answered: 409, hash_mismatch: 409, forbidden: 403, not_found: 404, bad_cipher: 400 };
  for (const [error, status] of Object.entries(want)) {
    const r = await handlePermReqAction(mk({ error }).deps, me, "perm_req_reply", { id: ID, hash: H, cipher: CIPHER }, USER);
    assertEquals([r.status, r.body.error], [status, error]);
  }
});

Deno.test("不留內容：資料庫出錯時只記函式名與錯誤代碼，網址、公鑰、密文、整個錯誤物件都不進 log", async () => {
  const err = { code: "23514", message: `new row violates ${CIPHER}`, details: `Failing row contains (${URL_OK}, ${PUB}, ${CIPHER})` };
  const logged = await capture(async () => {
    const a = await handlePermReqAction(mk({}, err).deps, me, "perm_req_reply", { id: ID, hash: H, cipher: CIPHER }, USER);
    const b = await handlePermReqAction(mk({}, err).deps, me, "perm_req_create", code, null);
    assertEquals([a.body.error, b.body.error], ["internal", "internal"]);
  });
  assertEquals(logged, ["asn_relay_perm_req_reply 23514", "asn_relay_perm_req_create 23514"]);
  for (const l of logged) for (const s of [URL_OK, PUB, CIPHER, "Failing row"]) assertFalse(l.includes(s));
});

Deno.test("登記：新動作在動作集合與簽章集合裡，網頁版一律拒絕", () => {
  assertEquals(PERM_REQ_ACTIONS.has("perm_req_reply"), true);
  assertEquals(PERM_REQ_SIGNED_ACTIONS.has("perm_req_reply"), true);
  assertEquals(WEB_DENIED_ACTIONS.has("perm_req_reply"), true);
});
