import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { ACCOUNT_ACTIONS, type AccountDeps, bearerToken, cleanDisplayName, handleAccountAction, parseNodeCreate } from "./account.ts";

const UID = "3f2b7c1e-9a41-4c1b-8d52-0a6f6c7e1b10";
const JWT = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ";
const DEV = "dev_abcdefghijklmnop1234";

type Call = { fn: string; args: Record<string, unknown> };

function fake(over: Partial<AccountDeps> = {}, rpcReply: (fn: string) => unknown = () => ({})) {
  const calls: Call[] = [];
  const tokens: string[] = [];
  const deps: AccountDeps = {
    verifyJwt: async (t) => { tokens.push(t); return t === JWT ? { id: UID, email: "a@example.com", name: "阿明" } : null; },
    rpc: async (fn, args) => { calls.push({ fn, args }); return { data: rpcReply(fn), error: null }; },
    sha256Hex: async (s) => "hash-" + [...s].reverse().join(""),
    newSecrets: () => ({ key: "NEWKEY_secret_value", bellTopic: "relay-bell-xyz" }),
    ...over,
  };
  return { deps, calls, tokens };
}
const bearer = `Bearer ${JWT}`;

Deno.test("bearerToken：只收 Bearer 加合理字元", () => {
  assertEquals(bearerToken(bearer), JWT);
  assertEquals(bearerToken(null), null);
  assertEquals(bearerToken("Basic abc"), null);
  assertEquals(bearerToken("Bearer short"), null);
  assertEquals(bearerToken("Bearer " + JWT + " extra"), null);
});

Deno.test("cleanDisplayName：去控制字元、限 40 字", () => {
  assertEquals(cleanDisplayName(" 阿\n明 "), "阿明");
  assertEquals(cleanDisplayName("字".repeat(60))?.length, 40);
  assertEquals(cleanDisplayName(""), null);
  assertEquals(cleanDisplayName(5), null);
});

Deno.test("parseNodeCreate：電腦名稱與 device_id 要合格", () => {
  assertEquals(parseNodeCreate({ name: "家用機", device_id: DEV }), { name: "家用機", machine: "家用機", device_id: DEV });
  assertEquals(parseNodeCreate({ name: "家用機", machine: "PC-1", device_id: DEV })?.machine, "PC-1");
  assertEquals(parseNodeCreate({ name: "", device_id: DEV }), null);
  assertEquals(parseNodeCreate({ name: "x", device_id: "short" }), null);
  assertEquals(parseNodeCreate({ name: "x", device_id: "bad id with spaces!!!" }), null);
  assertEquals(parseNodeCreate(null), null);
  assertEquals(parseNodeCreate([]), null);
});

Deno.test("沒帶或帶錯登入憑證：401，而且完全不碰資料庫", async () => {
  for (const action of ["account_bootstrap", "node_create", "node_claim"]) {
    for (const h of [null, "Bearer " + "x".repeat(40), "Bearer service_role_looking_thing_aaaaaaaa"]) {
      const f = fake();
      const r = await handleAccountAction(f.deps, action, h, "somekey12345", { name: "a", device_id: DEV });
      assertEquals(r.status, 401, `${action} ${h}`);
      assertEquals(f.calls.length, 0);
    }
  }
});

Deno.test("憑證驗證丟例外：500，不外洩內容", async () => {
  const f = fake({ verifyJwt: async () => { throw new Error("boom secret"); } });
  const r = await handleAccountAction(f.deps, "account_bootstrap", bearer, null, null);
  assertEquals(r.status, 500);
  assertEquals(JSON.stringify(r.body).includes("boom"), false);
  assertEquals(f.calls.length, 0);
});

Deno.test("account_bootstrap：用驗過的使用者 id 呼叫，body 裡的 id 不採用", async () => {
  const f = fake({}, () => ({ created: true, tenant: { serial: 5 }, nodes: [] }));
  const r = await handleAccountAction(f.deps, "account_bootstrap", bearer, null, { user: "evil", p_user: "evil" });
  assertEquals(r.status, 200);
  assertEquals(r.body.created, true);
  assertEquals(f.calls, [{ fn: "asn_account_bootstrap", args: { p_user: UID, p_email: "a@example.com", p_name: "阿明" } }]);
});

Deno.test("node_create：金鑰只在回應出現一次，資料庫只收雜湊", async () => {
  const f = fake({}, () => ({ id: "t5-abcd1234", bell_topic: "relay-bell-xyz", rotated: false }));
  const r = await handleAccountAction(f.deps, "node_create", bearer, null, { name: "家用機", device_id: DEV });
  assertEquals(r.status, 200);
  assertEquals(r.body, { id: "t5-abcd1234", key: "NEWKEY_secret_value", bell_topic: "relay-bell-xyz", rotated: false });
  const args = f.calls[0].args;
  assertEquals(args.p_key_hash, "hash-" + [..."NEWKEY_secret_value"].reverse().join(""));
  assertEquals(args.p_user, UID);
  assertEquals(JSON.stringify(f.calls).includes("NEWKEY_secret_value"), false, "金鑰明文不能送進資料庫");
});

Deno.test("node_create：每次呼叫都產生新金鑰（換新金鑰時舊的失效由資料庫處理）", async () => {
  let n = 0;
  const f = fake({ newSecrets: () => ({ key: "K" + ++n, bellTopic: "b" + n }) }, () => ({ id: "x", bell_topic: "b", rotated: true }));
  const a = await handleAccountAction(f.deps, "node_create", bearer, null, { name: "a", device_id: DEV });
  const b = await handleAccountAction(f.deps, "node_create", bearer, null, { name: "a", device_id: DEV });
  assertNotEquals(a.body.key, b.body.key);
});

Deno.test("node_create：輸入不合格 400；資料庫錯誤碼對映", async () => {
  const f = fake();
  assertEquals((await handleAccountAction(f.deps, "node_create", bearer, null, { name: "a" })).status, 400);
  assertEquals(f.calls.length, 0);
  const many = fake({}, () => ({ error: "too_many" }));
  assertEquals((await handleAccountAction(many.deps, "node_create", bearer, null, { name: "a", device_id: DEV })).status, 429);
  const inactive = fake({}, () => ({ error: "tenant_inactive" }));
  const r = await handleAccountAction(inactive.deps, "node_create", bearer, null, { name: "a", device_id: DEV });
  assertEquals(r.status, 403);
  assertEquals("key" in r.body, false, "失敗時不回金鑰");
});

Deno.test("node_claim：要帶現有節點金鑰，送雜湊；錯誤碼對映", async () => {
  const f = fake({}, () => ({ ok: true, already: false, node: "H" }));
  assertEquals((await handleAccountAction(f.deps, "node_claim", bearer, null, null)).status, 400);
  assertEquals(f.calls.length, 0);
  const r = await handleAccountAction(f.deps, "node_claim", bearer, "existing-node-key", null);
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, already: false, node: "H" });
  assertEquals(f.calls[0], { fn: "asn_node_claim", args: { p_user: UID, p_key_hash: "hash-" + [..."existing-node-key"].reverse().join("") } });
  assertEquals(JSON.stringify(f.calls).includes("existing-node-key"), false);
  for (const [code, status] of [["invalid_key", 403], ["already_claimed", 409], ["tenant_not_yours", 409]] as const) {
    const g = fake({}, () => ({ error: code }));
    const e = await handleAccountAction(g.deps, "node_claim", bearer, "existing-node-key", null);
    assertEquals(e.status, status);
    assertEquals(e.body, { error: code });
  }
});

Deno.test("資料庫回錯誤：500 且不外洩細節", async () => {
  const f = fake({ rpc: async () => ({ data: null, error: { message: "relation secret_table" } }) });
  const r = await handleAccountAction(f.deps, "account_bootstrap", bearer, null, null);
  assertEquals(r.status, 500);
  assertEquals(r.body, { error: "internal" });
});

Deno.test("未知動作：404（驗證通過之後）", async () => {
  const f = fake();
  assertEquals((await handleAccountAction(f.deps, "nope", bearer, null, null)).status, 404);
});

Deno.test("relay/index.ts：帳號動作只收 POST、交給 handleAccountAction（它先驗憑證），且在節點金鑰驗證之前", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const acct = src.indexOf("ACCOUNT_ACTIONS.has(action)");
  // Windows checkout 可能是 CRLF，所以用正規表示式找位置，不依賴換行字元
  const nodeKey = src.search(/const key = web \? null : req\.headers\.get\("x-relay-key"\);/); // 第 0 階段起這一行多了「網頁節點不用金鑰」的判斷（見 web_session.ts）
  assert(acct > 0 && nodeKey > acct, "帳號動作要排在節點金鑰驗證之前");
  const block = src.slice(acct, nodeKey);
  assert(block.includes('req.method !== "POST"'));
  assert(block.includes("handleAccountAction("));
  assert(src.includes("db.auth.getUser(token)") && src.includes("is_anonymous"), "憑證用 auth.getUser 驗，並拒絕匿名使用者");
});

Deno.test("migration：新函式只授權 service_role，資料表開 RLS", async () => {
  const sql = await Deno.readTextFile(new URL("../../migrations/20261021030000_account_login.sql", import.meta.url));
  for (const fn of ["asn_account_bootstrap(uuid, text, text)", "asn_node_claim(uuid, text)", "asn_node_create(uuid, text, text, text, text, text)", "asn_admin_adopt_tenant(text, integer)"]) {
    assert(sql.includes(`revoke all on function public.${fn} from public, anon, authenticated;`), fn);
    assert(sql.includes(`grant execute on function public.${fn} to service_role;`), fn);
  }
  assert(sql.includes("alter table relay.account_events enable row level security;"));
  assert(!/p_key\b[^_]/.test(sql.replace(/p_key_hash/g, "")), "資料庫函式不收金鑰明文，只收雜湊");
});

Deno.test("node_update_request：登入憑證決定使用者、body 的 user 被忽略；節點格式要合格", async () => {
  const f = fake({}, () => ({ ok: true, already: false, state: "pending" }));
  const r = await handleAccountAction(f.deps, "node_update_request", bearer, null, { node: "w02", user: "evil", p_user: "evil" });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, already: false, state: "pending" });
  assertEquals(f.calls, [{ fn: "asn_update_request", args: { p_user: UID, p_node: "w02" } }]);
  for (const bad of [null, [], {}, { node: "" }, { node: 5 }, { node: "a b" }, { node: "x".repeat(33) }]) {
    const g = fake();
    assertEquals((await handleAccountAction(g.deps, "node_update_request", bearer, null, bad)).status, 400, JSON.stringify(bad));
    assertEquals(g.calls.length, 0);
  }
});

Deno.test("node_update_request：別人的設備＝not_found 404、對方不在線 409、太頻繁 429、資料庫錯誤 500", async () => {
  for (const [code, status] of [["not_found", 404], ["asn_offline", 409], ["rate_limited", 429]] as const) {
    const f = fake({}, () => ({ error: code }));
    const r = await handleAccountAction(f.deps, "node_update_request", bearer, null, { node: "w02" });
    assertEquals(r.status, status, code);
    assertEquals(r.body, { error: code });
  }
  const f = fake({ rpc: async () => ({ data: null, error: { message: "db secret" } }) });
  const r = await handleAccountAction(f.deps, "node_update_request", bearer, null, { node: "w02" });
  assertEquals(r.status, 500);
  assertEquals(JSON.stringify(r.body).includes("secret"), false);
});

Deno.test("node_update_status：只傳登入使用者，回節點清單；沒憑證 401 不碰資料庫", async () => {
  const f = fake({}, () => [{ id: "w02", update: null }, { id: "H", update: { state: "taken", detail: null, at: "2026-10-21T00:00:00Z" } }]);
  const r = await handleAccountAction(f.deps, "node_update_status", bearer, null, { user: "evil" });
  assertEquals(r.status, 200);
  assertEquals((r.body.nodes as unknown[]).length, 2);
  assertEquals(f.calls, [{ fn: "asn_update_status", args: { p_user: UID } }]);
  const g = fake();
  for (const action of ["node_update_request", "node_update_status"]) {
    assertEquals((await handleAccountAction(g.deps, action, null, null, { node: "w02" })).status, 401);
  }
  assertEquals(g.calls.length, 0);
});

Deno.test("遠端更新：動作登錄在帳號動作、presence 回旗標、結果動作只動自己節點；migration 只授權 service_role", async () => {
  assert(ACCOUNT_ACTIONS.has("node_update_request") && ACCOUNT_ACTIONS.has("node_update_status"));
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(src.includes("await pollUpdate(async (fn, args) => await db.rpc(fn, args), me.id, p)"), "presence 用金鑰所屬節點問更新旗標");
  assert(/asn_relay_asn_update_result", \{ p_node: me\.id/.test(src), "結果只寫金鑰所屬的節點");
  const sql = await Deno.readTextFile(new URL("../../migrations/20261021070000_asn_remote_update.sql", import.meta.url));
  for (const fn of ["asn_update_request(uuid, text)", "asn_update_status(uuid)", "irori_relay_asn_update_poll(text, text)", "irori_relay_asn_update_result(text, boolean, text)"]) {
    assert(sql.includes(`revoke all on function public.${fn} from public, anon, authenticated;`), fn);
    assert(sql.includes(`grant execute on function public.${fn} to service_role;`), fn);
  }
  assert(sql.includes("alter table relay.asn_update_requests enable row level security;"));
  assert(sql.includes("owner_user = p_user"), "只有擁有者本人的節點可請求");
  assert(sql.includes("interval '30 minutes'"), "請求 30 分鐘過期");
});

Deno.test("node_setup_request：登入憑證決定使用者、body 的 user 被忽略；節點格式要合格；沒憑證 401 不碰資料庫", async () => {
  const f = fake({}, () => ({ ok: true, already: false, state: "pending" }));
  const r = await handleAccountAction(f.deps, "node_setup_request", bearer, null, { node: "NEWPC", user: "evil", p_user: "evil" });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, already: false, state: "pending" });
  assertEquals(f.calls, [{ fn: "asn_setup_request", args: { p_user: UID, p_node: "NEWPC" } }]);
  for (const bad of [null, [], {}, { node: "" }, { node: 5 }, { node: "a b" }, { node: "x".repeat(33) }]) {
    const g = fake();
    assertEquals((await handleAccountAction(g.deps, "node_setup_request", bearer, null, bad)).status, 400, JSON.stringify(bad));
    assertEquals(g.calls.length, 0);
  }
  const h = fake();
  for (const action of ["node_setup_request", "node_setup_status"]) assertEquals((await handleAccountAction(h.deps, action, null, null, { node: "NEWPC" })).status, 401);
  assertEquals(h.calls.length, 0);
});

Deno.test("node_setup_request（#933）：帶種類與裝置碼型本文時照傳；格式不對 400 不碰資料庫；沒帶仍是舊的兩參數", async () => {
  const sig = "C".repeat(86);
  const payload = JSON.stringify({ v: "asn-device-login-req-v1", rid: "A".repeat(22), t_node: "NEWPC", p_node: "PHONE", vendor: "codex", p_eph_pub: "B".repeat(43), exp: 1 });
  const f = fake({}, () => ({ ok: true, already: false, state: "pending" }));
  const r = await handleAccountAction(f.deps, "node_setup_request", bearer, null, { node: "NEWPC", kind: "codex", payload, sig, p_node: "PHONE", p_user: "evil" });
  assertEquals(r.status, 200);
  assertEquals(f.calls, [{ fn: "asn_setup_request", args: { p_user: UID, p_node: "NEWPC", p_kind: "codex", p_payload: payload, p_sig: sig, p_p_node: "PHONE" } }]);
  const g = fake({}, () => ({ ok: true }));
  await handleAccountAction(g.deps, "node_setup_request", bearer, null, { node: "NEWPC", kind: "agy" });
  assertEquals(g.calls[0].args, { p_user: UID, p_node: "NEWPC", p_kind: "agy", p_payload: null, p_sig: null, p_p_node: null });
  const mm = fake({}, () => ({ ok: true }));
  assertEquals((await handleAccountAction(mm.deps, "node_setup_request", bearer, null, { node: "NEWPC", kind: "minimax", payload, sig, p_node: "PHONE" })).status, 200);
  assertEquals(mm.calls[0].args, { p_user: UID, p_node: "NEWPC", p_kind: "minimax", p_payload: payload, p_sig: sig, p_p_node: "PHONE" });
  const old = fake({}, () => ({ ok: true }));
  await handleAccountAction(old.deps, "node_setup_request", bearer, null, { node: "NEWPC", kind: "claude" });
  assertEquals(old.calls[0].args, { p_user: UID, p_node: "NEWPC" }, "claude 且沒帶本文：照舊兩參數");
  for (const bad of [{ kind: "gemini" }, { kind: 5 }, { sig: "x" }, { sig: 5 }, { payload: "x".repeat(1025) }, { payload: "含\n控制字元" }, { p_node: "a b" }]) {
    const h = fake();
    assertEquals((await handleAccountAction(h.deps, "node_setup_request", bearer, null, { node: "NEWPC", ...bad })).status, 400, JSON.stringify(bad));
    assertEquals(h.calls.length, 0);
  }
});

Deno.test("node_setup_request（#1592）：mode 只有 install／relogin；沒帶＝照舊的兩參數；relogin 才多帶 p_mode；已有進行中的請求帶回那筆的 mode", async () => {
  const old = fake({}, () => ({ ok: true }));
  await handleAccountAction(old.deps, "node_setup_request", bearer, null, { node: "NEWPC", mode: "install" });
  assertEquals(old.calls[0].args, { p_user: UID, p_node: "NEWPC" }, "install：和舊版手機同一個呼叫形狀");
  const f = fake({}, () => ({ ok: true, already: false, state: "pending" }));
  const r = await handleAccountAction(f.deps, "node_setup_request", bearer, null, { node: "NEWPC", mode: "relogin", p_mode: "evil" });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, already: false, state: "pending" });
  assertEquals(f.calls, [{ fn: "asn_setup_request", args: { p_user: UID, p_node: "NEWPC", p_mode: "relogin" } }]);
  const a = fake({}, () => ({ ok: true, already: true, state: "taken", kind: "claude", mode: "relogin" }));
  assertEquals((await handleAccountAction(a.deps, "node_setup_request", bearer, null, { node: "NEWPC", mode: "install" })).body, { ok: true, already: true, state: "taken", kind: "claude", mode: "relogin" });
  const sig = "C".repeat(86);
  for (const bad of [{ mode: "update" }, { mode: "" }, { mode: 5 }, { mode: "RELOGIN" }, { mode: "relogin", kind: "codex", payload: "{}", sig, p_node: "PHONE" }, { mode: "relogin", kind: "agy" }]) {
    const g = fake();
    assertEquals((await handleAccountAction(g.deps, "node_setup_request", bearer, null, { node: "NEWPC", ...bad })).status, 400, JSON.stringify(bad));
    assertEquals(g.calls.length, 0);
  }
});

Deno.test("node_setup_code_fetch（#933）：只用登入憑證的本人、rid 格式要對；資料庫的錯誤照對照表", async () => {
  const ready = { state: "ready", t_node: "NEWPC", t_sign_pub: "T".repeat(43), t_eph_pub: "B".repeat(43), cipher: "E".repeat(100), t_sig: "D".repeat(86) };
  const f = fake({}, () => ready);
  const r = await handleAccountAction(f.deps, "node_setup_code_fetch", bearer, null, { rid: "A".repeat(22), p_user: "evil" });
  assertEquals(r.status, 200);
  assertEquals(r.body, ready);
  assertEquals(f.calls, [{ fn: "asn_setup_code_fetch", args: { p_user: UID, p_rid: "A".repeat(22) } }]);
  for (const bad of [null, {}, { rid: "short" }, { rid: 5 }, { rid: "A".repeat(21) + "!" }]) {
    const g = fake();
    assertEquals((await handleAccountAction(g.deps, "node_setup_code_fetch", bearer, null, bad)).status, 400, JSON.stringify(bad));
    assertEquals(g.calls.length, 0);
  }
  assertEquals((await handleAccountAction(fake({}, () => ({ error: "not_found" })).deps, "node_setup_code_fetch", bearer, null, { rid: "A".repeat(22) })).status, 404);
  const h = fake();
  assertEquals((await handleAccountAction(h.deps, "node_setup_code_fetch", null, null, { rid: "A".repeat(22) })).status, 401);
  assertEquals(h.calls.length, 0);
});

Deno.test("node_setup_request：別人的設備 404、對方不在線 409、太頻繁 429、資料庫錯誤 500 且不洩漏內容", async () => {
  for (const [code, status] of [["not_found", 404], ["asn_offline", 409], ["asn_outdated", 409], ["unsupported_platform", 409], ["rate_limited", 429]] as const) {
    const f = fake({}, () => ({ error: code }));
    const r = await handleAccountAction(f.deps, "node_setup_request", bearer, null, { node: "NEWPC" });
    assertEquals(r.status, status, code);
    assertEquals(r.body, { error: code });
  }
  const f = fake({ rpc: async () => ({ data: null, error: { message: "db secret" } }) });
  const r = await handleAccountAction(f.deps, "node_setup_request", bearer, null, { node: "NEWPC" });
  assertEquals(r.status, 500);
  assertEquals(JSON.stringify(r.body).includes("secret"), false);
});

Deno.test("node_setup_status：只傳登入使用者，回節點清單", async () => {
  const f = fake({}, () => [{ id: "NEWPC", setup: { state: "done", detail: null, replaced: null, at: "2026-11-02T00:00:00Z" } }, { id: "H", setup: null }]);
  const r = await handleAccountAction(f.deps, "node_setup_status", bearer, null, { user: "evil" });
  assertEquals(r.status, 200);
  assertEquals((r.body.nodes as unknown[]).length, 2);
  assertEquals(f.calls, [{ fn: "asn_setup_status", args: { p_user: UID } }]);
});

Deno.test("安裝並登入的遠端請求：動作只在帳號動作（要登入憑證）；presence 用金鑰所屬節點取走；結果動作只動自己節點", async () => {
  assert(ACCOUNT_ACTIONS.has("node_setup_request") && ACCOUNT_ACTIONS.has("node_setup_status"));
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(/asn_relay_setup_poll", \{ p_node: me\.id, p_version: p\.version \}/.test(src), "presence 用金鑰所屬節點與回報的版本問");
  assert(/asn_relay_setup_result", \{ p_node: me\.id/.test(src), "結果只寫金鑰所屬的節點");
  // 節點金鑰這邊沒有任何能「建立」請求的呼叫
  assert(!src.includes("asn_setup_request"), "節點金鑰的 Edge 路徑不能呼叫建立請求");
});

Deno.test("node_setup_request（#933）：這台已經有進行中的請求時多帶那筆的種類；沒有時不帶", async () => {
  const busy = fake({}, () => ({ ok: true, already: true, state: "taken", kind: "codex" }));
  assertEquals((await handleAccountAction(busy.deps, "node_setup_request", bearer, null, { node: "NEWPC", kind: "grok" })).body, { ok: true, already: true, state: "taken", kind: "codex" });
  const fresh = fake({}, () => ({ ok: true, already: false, state: "pending", kind: "codex" }));
  assertEquals((await handleAccountAction(fresh.deps, "node_setup_request", bearer, null, { node: "NEWPC" })).body, { ok: true, already: false, state: "pending" });
  const odd = fake({}, () => ({ ok: true, already: true, state: "pending", kind: 5 }));
  assertEquals((await handleAccountAction(odd.deps, "node_setup_request", bearer, null, { node: "NEWPC" })).body, { ok: true, already: true, state: "pending" });
});

Deno.test("node_setup_request（#1593）：帶節點金鑰就用金鑰認出手機並傳 p_requester_phone；沒帶、認不出、不是 claude、body 自填都不傳", async () => {
  const KEY = "phone-node-key-value";
  const reply = (fn: string) => fn === "asn_relay_auth" ? [{ id: "PHONE1", bell_topic: "b", role: "member", can_invite: false, tenant_id: null }] : { ok: true, already: false, state: "pending" };
  const f = fake({}, reply);
  const r = await handleAccountAction(f.deps, "node_setup_request", bearer, KEY, { node: "NEWPC", mode: "relogin", p_requester_phone: "evil", requester_phone: "evil", phone: "evil" });
  assertEquals(r.status, 200);
  assertEquals(f.calls[0], { fn: "asn_relay_auth", args: { p_key_hash: "hash-" + [...KEY].reverse().join("") } });
  assertEquals(f.calls[1], { fn: "asn_setup_request", args: { p_user: UID, p_node: "NEWPC", p_mode: "relogin", p_requester_phone: "PHONE1" } });
  assertEquals(f.calls.length, 2);
  // 沒帶金鑰：不查、不傳，body 自填的不收
  const n = fake({}, reply);
  await handleAccountAction(n.deps, "node_setup_request", bearer, null, { node: "NEWPC", p_requester_phone: "PHONE1" });
  assertEquals(n.calls, [{ fn: "asn_setup_request", args: { p_user: UID, p_node: "NEWPC" } }]);
  // 金鑰認不出來（空清單）、查詢出錯、回傳格式怪：都不傳，也不報錯
  for (const bad of [[], null, [{ id: 5 }], [{ id: "a b" }], [{}]]) {
    const g = fake({}, (fn) => fn === "asn_relay_auth" ? bad : { ok: true });
    const res = await handleAccountAction(g.deps, "node_setup_request", bearer, KEY, { node: "NEWPC" });
    assertEquals(res.status, 200, JSON.stringify(bad));
    assertEquals(g.calls[g.calls.length - 1].args, { p_user: UID, p_node: "NEWPC" }, JSON.stringify(bad));
  }
  const e = fake({ rpc: async (fn, args) => fn === "asn_relay_auth" ? { data: null, error: { message: "x" } } : { data: { ok: true }, error: null } });
  assertEquals((await handleAccountAction(e.deps, "node_setup_request", bearer, KEY, { node: "NEWPC" })).status, 200);
  // 不是 claude 種類：不查金鑰
  const k = fake({}, reply);
  await handleAccountAction(k.deps, "node_setup_request", bearer, KEY, { node: "NEWPC", kind: "agy" });
  assertEquals(k.calls.map((c) => c.fn), ["asn_setup_request"]);
  assertEquals("p_requester_phone" in k.calls[0].args, false);
  // 金鑰長度不合格：當沒帶
  const s = fake({}, reply);
  await handleAccountAction(s.deps, "node_setup_request", bearer, "short", { node: "NEWPC" });
  assertEquals(s.calls.map((c) => c.fn), ["asn_setup_request"]);
});
