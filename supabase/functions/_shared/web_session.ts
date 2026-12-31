import { handleDeviceWebPin, handleWebPinAction, pinNeeded, WEB_LOCKED_ALLOWED, WEB_PIN_ACTIONS, WEB_PIN_REQUIRED } from "./web_pin.ts";
import { type AuthUser, bearerToken, type DropLink, type Reply } from "./account.ts";
import { SIGN_HEADER, signedUserId } from "./owner_sign.ts";
import { pushNoticeIfDue } from "./notice_push.ts";
import type { PushDeps } from "./push_ctl.ts";
import { NODE_ID_RE, SIGN_PUB_RE, UUID_RE as UUID } from "./id_format.ts";
import { rpcCall } from "./rpc_call.ts";

export const WEB_HEADER = "x-asn-web";
export const WEB_FORBIDDEN = "web_forbidden";
export const WEB_FULL = "web_full";

export const WEB_DEVICE = /^[A-Za-z0-9_-]{16,64}$/;

export const WEB_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  "list",
  "whoami",
  "inbox",
  "ack",
  "chat_history",
  "read_sync",
  "avatar",
  "partner_avatar", "partner_note",
  "web_sessions_list",
  "web_logout_all",
  "web_logout",
  "web_logout_node",
  "web_pin_set", "web_pin_open", "web_lock",
  "room_list", "room_read", "room_post", "room_pin_get", "group_confirm_list", "group_invite_preview",
  "group_create", "group_rename", "group_leave", "group_invite_revoke", "group_invite_accept", "group_ai_remove",
  "asn_presence",
  "send", "sent_status",
  "attach_init", "attach_commit", "attach_url",
  "inbox_peek",
  "resume",
  "quota_read",
  "account_settings", "account_device_prefs", "account_chat_pins", "account_projects", "account_name",
  "tts", "tts_voices",
  "term_req_list", "term_req_decide", "launch", "launchers", "launch_cancel", "partner_op",
  "partner_ops", "partner_archive", "partner_usage_since", "acct_list", "acct_switch", "acct_switch_status",
  "acct_switch_cancel", "group_confirm_decide", "group_ai_add", "group_allow_others", "term_view_start", "term_view_report",
  "group_invite_create", "group_card_grant", "group_card_submit", "group_card_default_set", "group_card_empty_list", "group_card_find",
  "group_note_list", "pair_open", "room_delivered", "room_ack",
  "link_token", "web_key_publish", "web_ledger_key",
]);

export const WEB_READ_ONLY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  account_settings: ["ai_wake_limit", "other_account_auto", "web_idle_minutes", "security"],
};

export function webWriteBlocked(action: string, body: unknown): boolean {
  const fields = WEB_READ_ONLY_FIELDS[action];
  const o = asRecord(body);
  return !!fields && !!o && fields.some((k) => k in o);
}

export const DEVICE_WEB_ACTIONS: ReadonlySet<string> = new Set(["device_web_sessions", "device_web_logout", "device_web_logout_all", "device_web_pin_set"]);

export const WEB_DENIED_ACTIONS: ReadonlySet<string> = new Set([
  "device_web_sessions", "device_web_logout", "device_web_logout_all", "device_web_pin_set",
  "register", "reissue", "liff_login", "liff_invite_preview", "invite", "site_record_write", "node_create", "node_claim", "node_rotate_key", "cloud_node_create", "cloud_node_list", "cloud_node_revoke", "cloud_node_rename", "cloud_channel_list", "cloud_channel_invite", "cloud_channels_report",
  "node_setup_request", "node_setup_status", "node_setup_code_fetch", "node_device_key", "node_update_request", "node_update_status",
  "device_code_start", "device_code_poll", "device_code_approve", "device_code_peek", "device_key_publish", "device_key_alert", "device_key_bind_start", "device_rename", "leave", "link_gone",
  "device_replace_candidates", "device_replace", "device_replace_dismiss",
  "account_bootstrap", "account_notice_prefs",
  "account_flags",
  "group_member_remove", "group_member_update",
  "perm_req_create", "perm_req_take", "perm_req_result", "perm_req_reading", "perm_req_list", "perm_req_decide", "perm_req_reply",
  "screen_read_ask", "screen_read_take", "screen_read_answer", "screen_read_get",
  "term_req_create", "term_req_take", "term_req_result",
  "secret_request", "secret_fetch", "secret_pending", "secret_reply",
  "acct_login_alert",
  "launch_pending", "launch_result", "launch_cancel_result",
  "partner_op_pending", "partner_op_result", "partner_op_progress", "partner_sync", "partner_claim", "partner_list", "partner_succeed",
  "acct_report", "acct_switch_pending", "acct_switch_result", "acct_roster",
  "term_view_pending", "term_view_accept", "term_view_notice", "term_view_stop",
  "fp_show_request", "fp_show_status", "fp_show_end", "fp_show_take", "fp_show_ack",
  "asn_setup_result", "asn_setup_code_put", "asn_update_result",
  "acct_share_create", "acct_share_revoke", "usage_report", "usage_list", "site_meeting_add", "site_release_upsert", "site_item_upsert", "push_register", "push_unregister",
  "roster", "bridge_notice", "system_alert", "misroute_notice", "waiting_notice", "node_mismatch_notice", "mux_blind_notice", "mux_down_notice", "mux_resume_notice", "compact_notice", "outbox_bad_notice", "no_plugin_notice", "mail_undone_notice", "app_crash_notice", "chat_note",
  "set_name", "window_rename", "set_avatar", "set_partner_avatar", "partner_status", "partner_note_set", "status_nudge",
  "jev_pair", "presence_token",
  "report", "report_get",
  "attach_sweep",
  "group_upgrade",
  "room_create", "room_add", "room_remove", "room_pin_set", "room_confirm_request", "room_confirm_status", "room_card_use", "room_card_request",
]);

export type WebActionLevel = "A" | "B" | "C" | "D" | "待定";

export const WEB_ACTION_LEVELS: Readonly<Record<WebActionLevel, readonly string[]>> = {
  A: [
    "list", "whoami", "inbox", "ack", "inbox_peek", "resume", "chat_history", "read_sync", "avatar", "partner_avatar", "partner_note", "quota_read",
    "room_list", "room_read", "room_pin_get", "group_confirm_list", "group_invite_preview", "group_note_list",
    "group_card_empty_list", "group_card_find", "pair_open", "room_delivered", "room_ack",
    "account_settings", "account_device_prefs", "account_chat_pins", "account_projects", "account_name",
    "send", "sent_status", "attach_init", "attach_commit", "attach_url", "room_post", "asn_presence", "tts", "tts_voices",
    "group_create", "group_rename", "group_leave", "group_invite_accept", "group_invite_revoke", "group_ai_remove",
    "web_sessions_list", "web_logout_all", "web_logout", "web_logout_node",
    "web_pin_set", "web_pin_open", "web_lock",
  ],
  B: [
    "term_req_list", "term_req_decide",
    "launch", "launchers", "launch_cancel",
    "partner_op", "partner_ops", "partner_archive", "partner_usage_since",
    "acct_list", "acct_switch", "acct_switch_status", "acct_switch_cancel",
    "group_confirm_decide", "group_ai_add", "group_allow_others", "term_view_start", "group_card_grant", "group_card_submit",
    "group_card_default_set",
    "link_token", "web_key_publish", "web_ledger_key",
  ],
  C: ["term_view_report", "group_invite_create"],
  D: [
    "device_web_sessions", "device_web_logout", "device_web_logout_all", "device_web_pin_set",
    "register", "reissue", "liff_login", "liff_invite_preview", "invite", "leave", "node_create", "node_claim", "node_rotate_key", "node_device_key",
    "node_setup_request", "node_setup_status", "node_setup_code_fetch", "node_update_request", "node_update_status",
    "cloud_node_create", "cloud_node_list", "cloud_node_revoke", "cloud_node_rename", "cloud_channel_list", "cloud_channel_invite", "cloud_channels_report",
    "device_code_start", "device_code_poll", "device_code_approve", "device_code_peek", "device_key_publish", "device_key_alert", "device_key_bind_start", "link_gone",
    "device_replace_candidates", "device_replace", "device_replace_dismiss",
    "account_bootstrap", "account_notice_prefs", "account_flags",
    "perm_req_create", "perm_req_take", "perm_req_result", "perm_req_reading", "perm_req_list", "perm_req_decide", "perm_req_reply",
    "screen_read_ask", "screen_read_take", "screen_read_answer", "screen_read_get",
    "term_req_create", "term_req_take", "term_req_result",
    "secret_request", "secret_fetch", "secret_pending", "secret_reply",
    "launch_pending", "launch_result", "launch_cancel_result",
    "partner_op_pending", "partner_op_result", "partner_op_progress", "partner_sync", "partner_claim", "partner_list", "partner_succeed",
    "acct_report", "acct_switch_pending", "acct_switch_result", "acct_roster", "acct_login_alert",
    "term_view_pending", "term_view_accept", "term_view_notice", "term_view_stop",
    "fp_show_request", "fp_show_status", "fp_show_end", "fp_show_take", "fp_show_ack",
    "asn_setup_result", "asn_setup_code_put", "asn_update_result",
    "acct_share_create", "acct_share_revoke", "usage_report", "usage_list", "site_record_write", "site_meeting_add", "site_release_upsert", "site_item_upsert",
    "push_register", "push_unregister",
    "roster", "bridge_notice", "system_alert", "misroute_notice", "waiting_notice", "node_mismatch_notice", "mux_blind_notice", "mux_down_notice", "mux_resume_notice",
    "compact_notice", "outbox_bad_notice", "no_plugin_notice", "mail_undone_notice", "app_crash_notice", "chat_note", "set_partner_avatar", "partner_status", "partner_note_set", "status_nudge", "jev_pair", "presence_token", "report", "report_get",
    "attach_sweep", "group_upgrade", "room_create", "room_add", "room_remove", "room_pin_set", "room_confirm_request", "room_confirm_status",
    "room_card_use", "room_card_request",
  ],
  待定: ["set_name", "window_rename", "set_avatar", "device_rename", "group_member_remove", "group_member_update"],
};

export function parseOrigins(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const item of (raw ?? "").split(",")) {
    const s = item.trim();
    if (!s) continue;
    try {
      const u = new URL(s);
      if ((u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "localhost")) && u.origin === s.replace(/\/+$/, "")) out.push(u.origin);
    } catch { /* 不合格的設定值直接略過 */ }
  }
  return out;
}

export function webOrigins(env: (k: string) => string | undefined): string[] {
  return parseOrigins(env("ASN_WEB_ORIGINS"));
}

export const isWebOrigin = (origins: readonly string[], origin: string | null | undefined): boolean => !!origin && origins.includes(origin);

const CORS_ALLOW_HEADERS = "content-type, x-asn-user, x-asn-web, authorization, apikey, x-client-info";

/** 跨來源許可標頭：只給網頁版網域、回確切網址（不用 *、不反射別的來源）、不允許帶 cookie */
export function webCorsHeaders(origins: readonly string[], origin: string | null | undefined): Record<string, string> | null {
  if (!isWebOrigin(origins, origin)) return null;
  return {
    "access-control-allow-origin": origin as string,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": CORS_ALLOW_HEADERS,
    "access-control-max-age": "600",
    vary: "origin",
  };
}

/** 預檢請求：只認網頁版網域；其他來源回 null（由呼叫端照舊處理） */
export function webPreflight(origins: readonly string[], req: Request): Response | null {
  if (req.method !== "OPTIONS") return null;
  const h = webCorsHeaders(origins, req.headers.get("origin"));
  return h ? new Response(null, { status: 204, headers: h }) : null;
}

/** 回應補上跨來源許可標頭（只對網頁版網域；其他來源原樣回） */
export function withWebCors(origins: readonly string[], req: Request, res: Response): Response {
  const h = webCorsHeaders(origins, req.headers.get("origin"));
  if (!h) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(h)) out.headers.set(k, v);
  return out;
}

const b64uDecode = (s: string): string => {
  const p = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/**
 * 從登入憑證取 session_id。簽章已由驗證服務驗過，這裡只解碼；格式不對、沒有、或 sub 對不上驗過的使用者都回 null。
 * 缺值不是錯誤：電腦與手機的舊憑證可能沒有，由呼叫端依來源決定要不要拒絕。
 */
export function sessionIdOfToken(token: string, expectedUser?: string): string | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const p = JSON.parse(b64uDecode(parts[1])) as Record<string, unknown>;
    if (typeof p.session_id !== "string" || !UUID.test(p.session_id)) return null;
    if (expectedUser !== undefined && p.sub !== expectedUser) return null;
    return p.session_id.toLowerCase();
  } catch {
    return null;
  }
}

/** 驗證結果只記幾秒：同一個請求裡的閘道與簽章驗證用同一次結果，不重複打驗證服務。只記成功的 */
export function memoVerify(
  verify: (token: string) => Promise<AuthUser | null>,
  ttlMs = 3000,
  now: () => number = Date.now,
): (token: string) => Promise<AuthUser | null> {
  const seen = new Map<string, { at: number; user: AuthUser }>();
  return async (token) => {
    const t = now();
    const hit = seen.get(token);
    if (hit && t - hit.at < ttlMs) return hit.user;
    const user = await verify(token);
    if (user) {
      if (seen.size > 500) for (const [k, v] of seen) if (t - v.at >= ttlMs) seen.delete(k);
      if (seen.size > 500) seen.clear();
      seen.set(token, { at: t, user });
    }
    return user;
  };
}

/** 瀏覽器摘要（只取名稱與系統，不存完整 User-Agent） */
export function browserLabel(ua: string | null | undefined): string {
  const s = typeof ua === "string" ? ua.slice(0, 400) : "";
  const browser = /Edg(e|A|iOS)?\//.test(s) ? "Edge" : /OPR\/|Opera/.test(s) ? "Opera" : /Firefox\/|FxiOS\//.test(s) ? "Firefox"
    : /Chrome\/|CriOS\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : "";
  const os = /iPhone|iPad|iPod/.test(s) ? "iOS" : /Android/.test(s) ? "Android" : /Windows/.test(s) ? "Windows" : /Mac OS X|Macintosh/.test(s) ? "macOS" : /Linux|X11/.test(s) ? "Linux" : "";
  if (!browser && !os) return "瀏覽器";
  return os ? `${browser || "瀏覽器"}（${os}）` : browser;
}

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export interface WebDeps {
  verifyJwt: (token: string) => Promise<AuthUser | null>;
  rpc: Rpc;
  sha256Hex: (s: string) => Promise<string>;
  origins: readonly string[];
  pin?: boolean;
  dropLinks?: (tenant: string, nodes: string[]) => Promise<unknown>;
  knockViews?: (topics: string[]) => Promise<unknown>;
}

export interface WebMe {
  id: string;
  bell_topic: string;
  role: string;
  tenant_id: string | null;
  ends_at?: number;
}

export interface WebNotice {
  notify: string;
  bell_topics: string[];
  mail_id: string | null;
}

export type WebGate =
  | { kind: "none" }
  | { kind: "reply"; status: number; body: Record<string, unknown>; first?: { me: WebMe; notice: WebNotice } }
  | { kind: "web"; me: WebMe; user: AuthUser; sessionId: string; notice: WebNotice | null };

export interface WebRequestInfo {
  action: string | null;
  origin: string | null;
  hasKey: boolean;
  device: string | null;
  userHeader: string | null;
  userAgent: string | null;
}

/** 從請求取出閘道要看的欄位（標頭名稱集中在這裡） */
export function webRequestInfo(req: Request, action: string | null): WebRequestInfo {
  return {
    action, origin: req.headers.get("origin"), hasKey: !!req.headers.get("x-relay-key"), device: req.headers.get(WEB_HEADER),
    userHeader: req.headers.get(SIGN_HEADER), userAgent: req.headers.get("user-agent"),
  };
}

/** 非網頁路線的請求裡要檢查的登入憑證：登入憑證標頭（簽章），以及帳號動作／裝置授權動作的 Authorization */
export function webCredentialTokens(req: Request, action: string | null, usesAuthorization: (a: string) => boolean): string[] {
  const out: string[] = [];
  if (action && usesAuthorization(action)) {
    const a = bearerToken(req.headers.get("authorization"));
    if (a) out.push(a);
  }
  const u = bearerToken(req.headers.get(SIGN_HEADER));
  if (u) out.push(u);
  return out;
}

const reply = (status: number, error: string): WebGate => ({ kind: "reply", status, body: { error } });

const textsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === "string" && t.length > 0) : []);

const asRecord = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function parseMe(v: unknown): WebMe | null {
  const o = asRecord(v);
  if (!o || typeof o.id !== "string" || typeof o.bell_topic !== "string" || typeof o.role !== "string") return null;
  const ends = typeof o.ends_at === "number" && Number.isInteger(o.ends_at) ? { ends_at: o.ends_at } : {};
  return { id: o.id, bell_topic: o.bell_topic, role: o.role, tenant_id: typeof o.tenant_id === "string" ? o.tenant_id : null, ...ends };
}

function parseNotice(v: unknown): WebNotice | null {
  const o = asRecord(v);
  if (!o) return null;
  return { notify: typeof o.notify === "string" ? o.notify : "failed", bell_topics: textsOf(o.bell_topics), mail_id: typeof o.mail_id === "string" ? o.mail_id : null };
}

function parseEnded(v: unknown): { tenant: string; nodes: string[]; viewTopics: string[] } | null {
  const o = asRecord(v);
  const nodes = textsOf(o?.nodes);
  return typeof o?.tenant === "string" && nodes.length > 0 ? { tenant: o.tenant, nodes, viewTopics: textsOf(o.view_topics) } : null;
}

const viewTopicsOf = (d: Record<string, unknown>): { viewTopics?: string[] } => {
  const t = textsOf(d.view_topics);
  return t.length > 0 ? { viewTopics: t } : {};
};

export async function announceWebLogin(
  deps: { ring: (topic: string) => Promise<void>; push: PushDeps; background: (p: Promise<unknown>) => void },
  g: { me: WebMe; notice: WebNotice | null },
): Promise<void> {
  const n = g.notice;
  if (!n) return;
  for (const t of n.bell_topics) await deps.ring(t);
  if (n.notify === "sent" && n.mail_id) deps.background(pushNoticeIfDue(deps.push, g.me.id, "owner_mail", n.mail_id));
}

export async function registerWebLogin(deps: WebDeps, info: { origin: string | null; device: string | null; userAgent: string | null; token: string }): Promise<WebGate> {
  return await gateWebRequest(deps, { action: "whoami", origin: info.origin, hasKey: false, device: info.device, userHeader: "Bearer " + info.token, userAgent: info.userAgent });
}

export async function gateWebRequest(deps: WebDeps, r: WebRequestInfo): Promise<WebGate> {
  const fromWeb = isWebOrigin(deps.origins, r.origin);
  if (r.hasKey) return fromWeb ? reply(403, WEB_FORBIDDEN) : { kind: "none" };
  if (!fromWeb && !r.device) return { kind: "none" };
  if (!fromWeb) return reply(403, WEB_FORBIDDEN);
  if (!r.device || !WEB_DEVICE.test(r.device)) return reply(401, "unauthorized");
  const token = bearerToken(r.userHeader);
  if (!token) return reply(401, "unauthorized");
  let user: AuthUser | null = null;
  try {
    user = await deps.verifyJwt(token);
  } catch (e) {
    console.error("web verifyJwt", String(e));
  }
  if (!user) return reply(401, "unauthorized");
  const sessionId = user.sessionId && UUID.test(user.sessionId) ? user.sessionId.toLowerCase() : null;
  if (!sessionId) return reply(401, "unauthorized");
  const allowed = r.action !== null && WEB_ALLOWED_ACTIONS.has(r.action) && (!!deps.pin || !WEB_PIN_ACTIONS.has(r.action));
  const { data, error } = await deps.rpc("asn_relay_web_touch", {
    p_user: user.id, p_session: sessionId, p_device_hash: await deps.sha256Hex("asn-web-device:" + r.device),
    p_label: browserLabel(r.userAgent), p_create: allowed, ...(deps.pin ? { p_pin: true } : {}),
  });
  if (error) { console.error("web_touch", error); return reply(500, "internal"); }
  const d = asRecord(data);
  if (!d) return reply(500, "internal");
  const ended = parseEnded(d.ended);
  if (ended) await deps.dropLinks?.(ended.tenant, ended.nodes);
  if (ended && ended.viewTopics.length > 0) await deps.knockViews?.(ended.viewTopics);
  switch (d.error) {
    case undefined: break;
    case "signed_out": case "forbidden": case "bad_request": return reply(401, "unauthorized");
    case "unknown": return reply(403, WEB_FORBIDDEN);
    case "too_many": return reply(429, WEB_FULL);
    case "tenant_inactive": return reply(403, "tenant_inactive");
    default: return reply(400, "bad_request");
  }
  const me = parseMe(d.node);
  if (!me) return reply(500, "internal");
  if (!allowed) return reply(403, WEB_FORBIDDEN);
  const notice = d.created === true && d.first === true ? parseNotice(d.notice) : null;
  const need = deps.pin && !WEB_LOCKED_ALLOWED.has(r.action ?? "") ? pinNeeded(d) : null;
  if (need) return { kind: "reply", status: 403, body: { error: WEB_PIN_REQUIRED, ...need }, ...(notice ? { first: { me, notice } } : {}) };
  return { kind: "web", me, user, sessionId, notice };
}

export async function webCredentialCheck(
  deps: Pick<WebDeps, "verifyJwt" | "rpc">,
  tokens: readonly (string | null | undefined)[],
  cache: Map<string, number> = sessionKindCache,
  now: () => number = Date.now,
): Promise<"web" | "no" | "error"> {
  for (const token of tokens) {
    if (!token) continue;
    let user: AuthUser | null = null;
    try {
      user = await deps.verifyJwt(token);
    } catch (e) {
      console.error("web credential verify", String(e));
      return "error";
    }
    const sid = user?.sessionId && UUID.test(user.sessionId) ? user.sessionId.toLowerCase() : null;
    if (!sid) continue;
    // 記下「這個 session 是不是網頁」：是網頁的永久記住（不會變回一般）；不是的只記一分鐘，省得每個簽章請求都多查一次資料庫
    let until = cache.get(sid);
    if (until === undefined || until <= now()) {
      const { data, error } = await deps.rpc("asn_relay_web_session_is_web", { p_session: sid });
      if (error || typeof data !== "boolean") return "error";
      if (cache.size > 2000) cache.clear();
      until = data ? Infinity : now() + NOT_WEB_TTL_MS;
      cache.set(sid, until);
      if (data) return "web";
    } else if (until === Infinity) {
      return "web";
    }
  }
  return "no";
}
const NOT_WEB_TTL_MS = 60_000;
const sessionKindCache = new Map<string, number>();

type ActionReply = Reply & { bellTopics: string[]; notice?: WebNotice; viewTopics?: string[] };

const LOGOUT_ERRORS: Record<string, { status: number; message: string }> = {
  not_found: { status: 404, message: "找不到這筆網頁登入，請重新整理登入清單再試。" },
  not_owner: { status: 403, message: "這台設備不能管理這個帳號的網頁登入，請重新登入 ASN 再試。" },
  bad_request: { status: 400, message: "這筆登入的資料不完整，請重新整理登入清單再試。" },
  internal: { status: 500, message: "後台出了問題，請稍後再試。" },
};

const failWith = (fn: string) => (code: string): ActionReply => {
  const known = code in LOGOUT_ERRORS;
  if (!known) console.error(fn, code);
  const key = known ? code : "internal";
  return { status: LOGOUT_ERRORS[key].status, body: { error: key, message: LOGOUT_ERRORS[key].message }, bellTopics: [] };
};
const callRpc = (deps: Pick<WebDeps, "rpc">, fn: string, args: Record<string, unknown>) => rpcCall(failWith(fn), true)(deps, fn, args);

const topicsOf = (d: Record<string, unknown>): string[] => textsOf(d.bell_topics);

const LOGOUT_NODES_MAX = 20;
const dropAllOf = (d: Record<string, unknown>): DropLink => {
  const nodes = textsOf(d.nodes);
  return Array.isArray(d.nodes) && nodes.length === d.nodes.length && nodes.length <= LOGOUT_NODES_MAX ? { nodes } : {};
};

const logoutReply = (d: Record<string, unknown>, dropLink: DropLink): ActionReply =>
  ({ status: 200, body: { ok: true, count: typeof d.count === "number" ? d.count : 0 }, bellTopics: topicsOf(d), dropLink, ...viewTopicsOf(d) });

const nodeOfBody = (b: unknown): string | null => {
  const n = asRecord(b)?.node;
  return typeof n === "string" && NODE_ID_RE.test(n) ? n : null;
};

export async function handleWebAction(
  deps: Pick<WebDeps, "rpc" | "pin">,
  action: string,
  who: { user: AuthUser; sessionId: string; me: { id: string } },
  body: () => Promise<unknown> = () => Promise.resolve(null),
): Promise<ActionReply | null> {
  if (WEB_PIN_ACTIONS.has(action)) {
    const { told, ...r } = await handleWebPinAction(deps.rpc, action, { userId: who.user.id, sessionId: who.sessionId }, await body());
    const notice = parseNotice(told);
    return notice ? { ...r, notice } : r;
  }
  if (action === "web_sessions_list") {
    const { data, error } = await deps.rpc("asn_relay_web_sessions_list", { p_user: who.user.id, p_session: who.sessionId });
    if (error) { console.error("web_sessions_list", error); return { status: 500, body: { error: "internal" }, bellTopics: [] }; }
    return { status: 200, body: { sessions: Array.isArray(data) ? data : [], ...(deps.pin ? { pin: true } : {}) }, bellTopics: [] };
  }
  if (action === "web_logout_all") {
    const { data, error } = await deps.rpc("asn_relay_web_logout_all", { p_user: who.user.id });
    const d = asRecord(data);
    if (error || !d || d.error) { console.error("web_logout_all", error ?? d?.error); return { status: 500, body: { error: "internal" }, bellTopics: [] }; }
    return logoutReply(d, dropAllOf(d));
  }
  if (action === "web_logout" || action === "web_logout_node") {
    const node = action === "web_logout" ? who.me.id : nodeOfBody(await body());
    if (!node) return failWith("asn_relay_web_logout_one")("bad_request");
    const r = await callRpc(deps, "asn_relay_web_logout_one", { p_user: who.user.id, p_node: node });
    return "data" in r ? logoutReply(r.data, { node }) : r;
  }
  if (action === "web_key_publish") return await publishWebKey(deps, who, await body());
  if (action === "web_ledger_key") return await webLedgerKey(deps, who);
  return null;
}

async function publishWebKey(deps: Pick<WebDeps, "rpc">, who: { user: AuthUser; sessionId: string }, b: unknown): Promise<ActionReply> {
  const pub = asRecord(b)?.sign_pub;
  if (typeof pub !== "string" || !SIGN_PUB_RE.test(pub)) return { status: 400, body: { error: "bad_request" }, bellTopics: [] };
  const { data, error } = await deps.rpc("asn_relay_web_key_publish", { p_user: who.user.id, p_session: who.sessionId, p_sign_pub: pub });
  const d = asRecord(data);
  if (!error && d?.ok === true) return { status: 200, body: { ok: true }, bellTopics: [] };
  return keyRefused("web_key_publish", error, d);
}

function keyRefused(action: string, error: unknown, d: Record<string, unknown> | null): ActionReply {
  if (!error && d?.error === "locked") return { status: 403, body: { error: WEB_PIN_REQUIRED, ...pinNeeded({ pin: "enter" }) }, bellTopics: [] };
  if (!error && (d?.error === "not_found" || d?.error === "forbidden")) return { status: 401, body: { error: "unauthorized" }, bellTopics: [] };
  console.error(action, error ?? d?.error);
  return { status: 500, body: { error: "internal" }, bellTopics: [] };
}

const newLedgerKey = (): string => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function webLedgerKey(deps: Pick<WebDeps, "rpc">, who: { user: AuthUser; sessionId: string }): Promise<ActionReply> {
  const { data, error } = await deps.rpc("asn_relay_web_ledger_key", { p_user: who.user.id, p_session: who.sessionId, p_secret: newLedgerKey() });
  const d = asRecord(data);
  if (!error && typeof d?.id === "string" && typeof d.key === "string") return { status: 200, body: { id: d.id, key: d.key }, bellTopics: [] };
  return keyRefused("web_ledger_key", error, d);
}

export async function handleDeviceWebAction(
  deps: Pick<WebDeps, "rpc" | "verifyJwt" | "pin">,
  me: { id: string },
  action: string,
  signHeader: string | null,
  body: unknown,
): Promise<ActionReply> {
  const user = await signedUserId(deps.verifyJwt, signHeader);
  if (!user) return { status: 401, body: { error: "unauthorized", message: "登入已過期，請重新登入 ASN。" }, bellTopics: [] };
  if (action === "device_web_sessions") {
    const r = await callRpc(deps, "asn_relay_device_web_sessions", { p_user: user, p_actor: me.id });
    if (!("data" in r)) return r;
    return { status: 200, body: { sessions: Array.isArray(r.data.sessions) ? r.data.sessions : [], ...(deps.pin ? { pin: true } : {}) }, bellTopics: [] };
  }
  if (action === "device_web_pin_set" && deps.pin) return await handleDeviceWebPin(deps.rpc, me.id, user, body);
  const fn = "asn_relay_device_web_logout";
  let args: { p_node: string | null; p_all: boolean };
  if (action === "device_web_logout") {
    const node = nodeOfBody(body);
    if (!node) return failWith(fn)("bad_request");
    args = { p_node: node, p_all: false };
  } else if (action === "device_web_logout_all") {
    args = { p_node: null, p_all: true };
  } else {
    return failWith(fn)("bad_request");
  }
  const r = await callRpc(deps, fn, { p_user: user, p_actor: me.id, ...args });
  return "data" in r ? logoutReply(r.data, args.p_node === null ? dropAllOf(r.data) : { node: args.p_node }) : r;
}
