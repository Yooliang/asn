import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleAccountAction } from "./account.ts";
import { handleWebPresence } from "./asn_presence.ts";
import { SIGN_HEADER } from "./owner_sign.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS, webWriteBlocked } from "./web_session.ts";

const NODE = "w1";
const USER = "11111111-1111-4111-8111-111111111111";
const CHROME_LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";
const ADDED = [
  "asn_presence", "send", "sent_status", "attach_init", "attach_commit", "attach_url", "inbox_peek", "quota_read",
  "account_settings", "account_device_prefs", "account_chat_pins", "account_projects", "account_name", "tts", "tts_voices",
];
const PAIR = ["pair_open", "room_delivered", "room_ack"];
const NOTE = ["partner_note", "doing_watch"];
const CARD_READS = ["group_card_empty_list", "group_card_find", "group_note_list"];
const RESUME = ["resume"];
const PIN = ["web_pin_set", "web_pin_open", "web_lock"];
const BASE = [
  "list", "whoami", "inbox", "ack", "chat_history", "read_sync", "avatar", "partner_avatar",
  "web_sessions_list", "web_logout_all", "web_logout", "web_logout_node",
  "room_list", "room_read", "room_post", "room_pin_get", "group_confirm_list", "group_invite_preview",
  "group_create", "group_rename", "group_leave", "group_invite_revoke", "group_invite_accept", "group_ai_remove",
];
const indexSrc = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");

function presenceRig(result: { data?: unknown; error?: unknown } = { data: { ok: true }, error: null }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
  };
  return { deps: { rpc }, calls };
}

Deno.test("#4384 放行清單：原本 24 個加這張的 14 個、#5960 主人讀卡片清單的 2 個、#6737 成員張數的 1 個、#6215 斷線補漏的 1 個、#7891 PIN 的 3 個、#3069 兩人對話的 3 個、#2040 固定提醒的 1 個，再加 #4397 丁版的 B、C 級，不多不少；attach_sweep、account_flags 照舊禁止", () => {
  assertEquals([...WEB_ALLOWED_ACTIONS].sort(), [...BASE, ...ADDED, ...CARD_READS, ...RESUME, ...PIN, ...PAIR, ...NOTE, ...WEB_ACTION_LEVELS.B, ...WEB_ACTION_LEVELS.C].sort());
  for (const a of ["attach_sweep", "account_flags"]) {
    assert(WEB_DENIED_ACTIONS.has(a) && !WEB_ALLOWED_ACTIONS.has(a), a);
    assert(WEB_ACTION_LEVELS.D.includes(a), a + " 是 D 級");
  }
  for (const a of [...ADDED, ...CARD_READS, ...RESUME, ...PIN, ...PAIR, ...NOTE]) assert(WEB_ACTION_LEVELS.A.includes(a), a + " 是 A 級");
});

Deno.test("#4384 account_settings：網頁帶寫入欄位就擋、只讀放行；另外兩個帳號偏好讀寫都放行", () => {
  assertEquals(webWriteBlocked("account_settings", { ai_wake_limit: 5 }), true);
  assertEquals(webWriteBlocked("account_settings", { other_account_auto: false }), true);
  assertEquals(webWriteBlocked("account_settings", { web_idle_minutes: 10080 }), true);
  assertEquals(webWriteBlocked("account_settings", { ai_wake_limit: null }), true);
  assertEquals(webWriteBlocked("account_settings", {}), false);
  assertEquals(webWriteBlocked("account_settings", null), false);
  assertEquals(webWriteBlocked("account_device_prefs", { prefs: { rev: 1 } }), false);
  assertEquals(webWriteBlocked("account_chat_pins", { pins: {} }), false);
});

Deno.test("#4384 index.ts：帳號動作在網頁路線先擋 account_settings 寫入再進處理，身分用登入憑證標頭；網頁在線回報走專用處理", () => {
  const code = indexSrc;
  const i = (s: string) => {
    const at = code.indexOf(s);
    assert(at >= 0, "找不到：" + s);
    return at;
  };
  assert(i("if (web && webWriteBlocked(action, raw)) return json(403, { error: WEB_FORBIDDEN });") < i("const r = await handleAccountAction("));
  assert(code.includes("web ? req.headers.get(SIGN_HEADER) : req.headers.get(\"authorization\")"));
  assert(i('action === "asn_presence" && req.method === "POST" && web') < i('action === "asn_presence" && req.method === "POST") {'));
});

Deno.test("#4384 網頁在線回報：只寫在線那一列，視窗名是瀏覽器摘要，不帶平台，更新／安裝／平台／caps 那幾個附帶呼叫一個都不打", async () => {
  const r = presenceRig();
  const out = await handleWebPresence(r.deps, NODE, {
    window_name: "我亂填的", version: "0.3.1", status: "online", psm: null, platform: "windows", caps: { login_phone: 1 }, kind: "muse", update_state: "failed", presence_ready: true,
  }, CHROME_LINUX);
  assertEquals(out, { status: 200, body: { ok: true } });
  assertEquals(r.calls.map((c) => c.fn), ["asn_relay_asn_presence_set"]);
  const { p_node, p_version, p_status, p_psm, p_foreground, p_kind, p_update_state, ...rest } = r.calls[0].args;
  assertEquals({ p_node, p_version, p_status, p_psm, p_foreground, p_kind, p_update_state }, { p_node: NODE, p_version: "0.3.1", p_status: "online", p_psm: null, p_foreground: null, p_kind: null, p_update_state: null });
  assertEquals(Object.values(rest), ["Chrome（Linux）"], "視窗名是瀏覽器摘要");
});

Deno.test("#4384 網頁在線回報：關分頁送 offline 照寫；壞資料 400、不打資料庫；資料庫回錯照原本的狀態碼", async () => {
  const off = presenceRig();
  assertEquals((await handleWebPresence(off.deps, NODE, { version: "0.3.1", status: "offline" }, CHROME_LINUX)).status, 200);
  assertEquals(off.calls[0].args.p_status, "offline");
  for (const bad of [null, [], "x", { version: "壞", status: "online" }, { version: "0.3.1", status: "亂寫" }]) {
    const r = presenceRig();
    assertEquals((await handleWebPresence(r.deps, NODE, bad, CHROME_LINUX)).status, 400, JSON.stringify(bad));
    assertEquals(r.calls.length, 0);
  }
  for (const [error, status] of [["not_found", 404], ["too_many", 429], ["bad_request", 400]] as const) {
    assertEquals((await handleWebPresence(presenceRig({ data: { error } }).deps, NODE, { version: "0.3.1", status: "online" }, CHROME_LINUX)).status, status, error);
  }
  assertEquals((await handleWebPresence(presenceRig({ error: { message: "x" } }).deps, NODE, { version: "0.3.1", status: "online" }, CHROME_LINUX)).status, 500);
});

Deno.test("#8821 網頁在線回報：寫進去才把資料庫回應交給名單鈴；被擋下、資料庫出錯不交", async () => {
  const handed: unknown[] = [];
  const afterSet = (d: unknown) => { handed.push(d); };
  const ok = presenceRig({ data: { ok: true, bell_topics: ["bell-pc2"], bell_due_ms: 900 } });
  assertEquals((await handleWebPresence({ ...ok.deps, afterSet }, NODE, { version: "0.3.1", status: "online" }, CHROME_LINUX)).body, { ok: true });
  assertEquals(handed, [{ ok: true, bell_topics: ["bell-pc2"], bell_due_ms: 900 }]);
  for (const reply of [{ data: { error: "too_many" } }, { data: { error: "bad_request" } }, { error: { message: "x" } }]) {
    await handleWebPresence({ ...presenceRig(reply).deps, afterSet }, NODE, { version: "0.3.1", status: "online" }, CHROME_LINUX);
  }
  await handleWebPresence({ ...presenceRig().deps, afterSet }, NODE, { version: "壞", status: "online" }, CHROME_LINUX);
  assertEquals(handed.length, 1);
});

Deno.test("#8822 網頁在線回報：帶 next_within 就在寫完後設有效期，回應帶後台接受的秒數；沒帶回應照舊", async () => {
  const r = presenceRig();
  const live = { rpc: (fn: string, args: Record<string, unknown>) => fn === "asn_relay_presence_live" ? (r.calls.push({ fn, args }), Promise.resolve({ data: { ok: true, live_seconds: 600 }, error: null })) : r.deps.rpc(fn, args) };
  const out = await handleWebPresence(live, NODE, { version: "0.3.1", status: "online", next_within: 600 }, CHROME_LINUX);
  assertEquals(out, { status: 200, body: { ok: true, live_seconds: 600 } });
  assertEquals(r.calls.map((c) => c.fn), ["asn_relay_asn_presence_set", "asn_relay_presence_live"]);
  assertEquals(r.calls[1].args.p_next_within, 600);
  const old = presenceRig();
  assertEquals((await handleWebPresence(old.deps, NODE, { version: "0.3.1", status: "online" }, CHROME_LINUX)).body, { ok: true });
  assertEquals(old.calls.map((c) => c.fn), ["asn_relay_asn_presence_set"]);
});

Deno.test("#4384 帳號三動作用網頁登入憑證就能過：憑證放在登入憑證標頭，交給帳號處理的是同一個使用者", async () => {
  const seen: string[] = [];
  const deps = {
    verifyJwt: (t: string) => Promise.resolve(t === "web-token-0123456789abcdef" ? { id: USER, email: null, name: null, sessionId: null } : null),
    rpc: (fn: string, args: Record<string, unknown>) => {
      seen.push(fn + ":" + args.p_user);
      return Promise.resolve({ data: { prefs: null, pins: null, ai_wake_limit: 3 }, error: null });
    },
    sha256Hex: (s: string) => Promise.resolve(s),
    newSecrets: () => ({ key: "k", bellTopic: "b" }),
  };
  const headers = new Headers({ [SIGN_HEADER]: "Bearer web-token-0123456789abcdef" });
  for (const a of ["account_settings", "account_device_prefs", "account_chat_pins"]) {
    const r = await handleAccountAction(deps, a, headers.get(SIGN_HEADER), null, {});
    assertEquals(r.status, 200, a);
  }
  assertEquals(seen, [`asn_account_settings:${USER}`, `asn_account_web_idle:${USER}`, `asn_account_device_prefs:${USER}`, `asn_account_chat_pins:${USER}`]);
});
