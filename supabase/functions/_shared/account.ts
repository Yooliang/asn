// 登入帳號的動作（人類動作）：account_bootstrap、account_name（讀／改帳號層的名字）、node_create、node_claim、遠端更新，以及雲端代理邀請（cloud_node_create／list／revoke）。
// 身分一律來自 Supabase 登入憑證（Authorization: Bearer <access_token>）驗證後的使用者，body 裡不收使用者 id；
// node_claim 另外要 x-relay-key（現有節點金鑰）證明擁有；node_create 發新金鑰，只在這次回應裡出現一次，資料庫只存雜湊。
// 所有資料庫存取經 SECURITY DEFINER 函式（只授權 service_role）。見 docs/AUTH.md。
import { parseSelfName } from "./node_name.ts";
import { isReservedSender } from "./reserved_sender.ts";
import { CONTROL_CHARS } from "./control_chars.ts";
import { NODE_ID_RE, UUID_RE as UUID } from "./id_format.ts";
import { WEB_IDLE_OPTIONS } from "./web_idle.ts";
import { visibleName } from "./visible_name.ts";
import type { LinkNews } from "./link_push.ts";
import { type AccountSecurity, accountSecurity, securityPatch } from "./account_security.ts";

export const ACCOUNT_ACTIONS = new Set(["account_bootstrap", "node_create", "node_claim", "node_update_request", "node_update_status", "node_setup_request", "node_setup_status", "node_setup_code_fetch", "node_device_key", "cloud_node_create", "cloud_node_list", "cloud_node_revoke", "cloud_node_rename", "account_name", "account_settings", "account_device_prefs", "account_chat_pins", "account_projects", "account_notice_prefs"]);

export interface AuthUser {
  id: string;
  email: string | null;
  name: string | null;
  /** 登入憑證裡的 session_id（UUID）；憑證沒有或格式不對就是 null／沒帶。網頁版靠它辨認是哪一個網頁登入（見 web_session.ts） */
  sessionId?: string | null;
}

export interface AccountDeps {
  /** 驗證登入憑證；無效、過期、不是使用者（例如拿 anon／service key 來）一律回 null */
  verifyJwt: (token: string) => Promise<AuthUser | null>;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  sha256Hex: (s: string) => Promise<string>;
  /** 產生新的節點金鑰與門鈴頻道（測試可換成固定值） */
  newSecrets: () => { key: string; bellTopic: string };
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
  dropLink?: DropLink;
  news?: { user: string; what: LinkNews };
}

function savedNews(user: string, kind: "device_prefs" | "chat_pins", d: Record<string, unknown>, saved: unknown): Pick<Reply, "news"> {
  const rev = (saved as { rev?: unknown } | null | undefined)?.rev;
  return d?.changed === true && typeof rev === "number" ? { news: { user, what: { kind, rev } } } : {};
}

export type DropLink = { node?: string; nodes?: string[] };

const DEVICE_ID = /^[A-Za-z0-9_-]{16,64}$/;

export function bearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]{20,4096})$/.exec(header.trim());
  return m ? m[1] : null;
}

export function cleanDisplayName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = visibleName(v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ""));
  if (!s) return null;
  const t = Array.from(s).slice(0, 40).join("");
  return isReservedSender(s) || isReservedSender(t) ? null : t;
}

export interface NodeCreateInput {
  name: string;
  machine: string;
  device_id: string;
}

/** node_create 的輸入：電腦名稱（1～40 字）與 device_id（本機自產的亂數，16～64 字）。不合格回 null */
export function parseNodeCreate(b: unknown): NodeCreateInput | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>;
  const name = parseSelfName(o.name);
  const machine = parseSelfName(o.machine ?? o.name);
  if (name === null || machine === null) return null;
  if (typeof o.device_id !== "string" || !DEVICE_ID.test(o.device_id)) return null;
  return { name, machine, device_id: o.device_id };
}

const ERR_STATUS: Record<string, number> = {
  invalid_key: 403,
  already_claimed: 409,
  tenant_not_yours: 409,
  tenant_inactive: 403,
  too_many: 429,
  bad_request: 400,
  not_found: 404,
  asn_offline: 409,
  asn_outdated: 409,
  unsupported_platform: 409,
  rate_limited: 429,
  too_large: 413,
};

function cleanKeyList(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > 200) return null;
  const out: string[] = [];
  for (const k of v) {
    if (typeof k !== "string" || !NODE_ID_RE.test(k) || out.includes(k)) return null;
    out.push(k);
  }
  return out;
}
/** 設備偏好：三個節點鍵陣列＋rev（0～2^53 的整數毫秒）；多餘欄位丟掉，任何一項不合格就整份拒絕（回 null） */
export function cleanDevicePrefs(v: unknown): { order: string[]; shown: string[]; removed: string[]; rev: number } | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const order = cleanKeyList(o.order), shown = cleanKeyList(o.shown), removed = cleanKeyList(o.removed);
  if (!order || !shown || !removed) return null;
  if (typeof o.rev !== "number" || !Number.isSafeInteger(o.rev) || o.rev < 0) return null;
  return { order, shown, removed, rev: o.rev };
}

const CHAT_PINS_MAX = 50;
const CHAT_UNPINNED_MAX = 200;
const CHAT_ID_MAX = 200;
// deno-lint-ignore no-control-regex
function cleanChatPinList(v: unknown, max: number): { id: string; at: number }[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: { id: string; at: number }[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return null;
    const { id, at } = e as Record<string, unknown>;
    if (typeof id !== "string" || id.length === 0 || id.length > CHAT_ID_MAX || CONTROL_CHARS.test(id)) return null;
    if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || at > Number.MAX_SAFE_INTEGER) return null;
    out.push({ id, at: Math.floor(at) });
  }
  return out;
}
/** 對話釘選：pins（最多 50）／unpinned（最多 200）各筆 { id, at }＋rev（遞增版本號，0～2^53 的整數）；
 *  id 只擋空字串、控制字元、超過 200 字（中文與空白放行，不比用戶端嚴）；多餘欄位丟掉，任何一項不合格就整份拒絕（回 null） */
export function cleanChatPins(v: unknown): { pins: { id: string; at: number }[]; unpinned: { id: string; at: number }[]; rev: number } | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const pins = cleanChatPinList(o.pins, CHAT_PINS_MAX), unpinned = cleanChatPinList(o.unpinned, CHAT_UNPINNED_MAX);
  if (!pins || !unpinned) return null;
  if (typeof o.rev !== "number" || !Number.isSafeInteger(o.rev) || o.rev < 0) return null;
  return { pins, unpinned, rev: o.rev };
}

const PROJECT_ID = /^[a-z0-9]{6,16}$/;
const PROJECTS_MAX = 30, PROJECT_REMOVED_MAX = 100, PROJECT_MEMBERS_MAX = 400, PROJECT_NAME_MAX = 20;
const isProjectId = (v: unknown): v is string => typeof v === "string" && PROJECT_ID.test(v);
const isStamp = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

function cleanEach<T>(v: unknown, max: number, one: (o: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: T[] = [];
  for (const e of v) {
    const item = e && typeof e === "object" && !Array.isArray(e) ? one(e as Record<string, unknown>) : null;
    if (!item) return null;
    out.push(item);
  }
  return out;
}

export function cleanProjects(v: unknown) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const projects = cleanEach(o.projects, PROJECTS_MAX, ({ id, name, born, at }) =>
    isProjectId(id) && typeof name === "string" && name !== "" && [...name].length <= PROJECT_NAME_MAX && !CONTROL_CHARS.test(name) && isStamp(born) && isStamp(at) ? { id, name, born, at } : null);
  const removed = cleanEach(o.removed, PROJECT_REMOVED_MAX, ({ id, at, into }) =>
    isProjectId(id) && isStamp(at) && (into === undefined || isProjectId(into)) ? { id, at, ...(into !== undefined && { into }) } : null);
  const members = cleanEach(o.members, PROJECT_MEMBERS_MAX, ({ chat, project, at }) =>
    typeof chat === "string" && chat !== "" && chat.length <= CHAT_ID_MAX && !CONTROL_CHARS.test(chat) && (project === "" || isProjectId(project)) && isStamp(at) ? { chat, project, at } : null);
  if (!projects || !removed || !members) return null;
  if (typeof o.rev !== "number" || !Number.isSafeInteger(o.rev) || o.rev < 0) return null;
  return { projects, removed, members, rev: o.rev };
}

function mapError(code: string): Reply {
  return { status: ERR_STATUS[code] ?? 400, body: { error: code } };
}

/**
 * 處理三個帳號動作。authHeader＝Authorization 標頭；relayKey＝x-relay-key 標頭（node_claim 用；node_setup_request 靠它認出發出請求的手機）；body＝JSON 內容（可為 null）。
 * 順序固定：先驗登入憑證，沒過就不碰資料庫。
 */
export async function handleAccountAction(
  deps: AccountDeps,
  action: string,
  authHeader: string | null,
  relayKey: string | null,
  body: unknown,
): Promise<Reply> {
  const token = bearerToken(authHeader);
  if (!token) return { status: 401, body: { error: "unauthorized" } };
  let user: AuthUser | null = null;
  try {
    user = await deps.verifyJwt(token);
  } catch (e) {
    console.error("verifyJwt", String(e));
    return { status: 500, body: { error: "internal" } };
  }
  if (!user || !UUID.test(user.id)) return { status: 401, body: { error: "unauthorized" } };

  if (action === "account_bootstrap") {
    const { data, error } = await deps.rpc("asn_account_bootstrap", { p_user: user.id, p_email: user.email, p_name: user.name });
    if (error) { console.error("account_bootstrap", error); return { status: 500, body: { error: "internal" } }; }
    return { status: 200, body: data as Record<string, unknown> };
  }

  if (action === "node_claim") {
    if (typeof relayKey !== "string" || relayKey.length < 8 || relayKey.length > 200) {
      return { status: 400, body: { error: "bad_request" } };
    }
    const { data, error } = await deps.rpc("asn_node_claim", { p_user: user.id, p_key_hash: await deps.sha256Hex(relayKey) });
    if (error) { console.error("node_claim", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { ok: true, already: d?.already === true, node: d?.node } };
  }

  if (action === "node_create") {
    const input = parseNodeCreate(body);
    if (!input) return { status: 400, body: { error: "bad_request" } };
    const { key, bellTopic } = deps.newSecrets();
    // 金鑰本身不進資料庫：只送雜湊。回應裡的金鑰只這一次，之後沒有任何動作能再讀出它。
    const { data, error } = await deps.rpc("asn_node_create", {
      p_user: user.id, p_name: input.name, p_machine: input.machine, p_device_id: input.device_id,
      p_key_hash: await deps.sha256Hex(key), p_bell_topic: bellTopic,
    });
    if (error) { console.error("node_create", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    const reply = { status: 200, body: { id: d.id, key, bell_topic: d.bell_topic, rotated: d.rotated === true } };
    return d.rotated === true && typeof d.id === "string" ? { ...reply, dropLink: { node: d.id } } : reply;
  }

  if (action === "account_name") {
    const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    let name: string | null = null;
    if (o.name !== undefined && o.name !== null) {
      name = cleanDisplayName(o.name);
      if (name === null) return { status: 400, body: { error: "bad_request" } };
    }
    const fallback = o.fill_default === false ? null : cleanDisplayName(user.name) ?? cleanDisplayName((user.email ?? "").split("@")[0]);
    const { data, error } = await deps.rpc("asn_account_name", { p_user: user.id, p_name: name, p_default: fallback });
    if (error) { console.error("account_name", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { name: d.name } };
  }

  if (action === "account_settings") {
    const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    let limit: number | null = null;
    if (o.ai_wake_limit !== undefined && o.ai_wake_limit !== null) {
      if (typeof o.ai_wake_limit !== "number" || !Number.isInteger(o.ai_wake_limit) || o.ai_wake_limit < 0 || o.ai_wake_limit > 200) {
        return { status: 400, body: { error: "bad_request" } };
      }
      limit = o.ai_wake_limit;
    }
    let idleMinutes: number | null = null;
    if (o.web_idle_minutes !== undefined && o.web_idle_minutes !== null) {
      if (typeof o.web_idle_minutes !== "number" || !WEB_IDLE_OPTIONS.includes(o.web_idle_minutes)) return { status: 400, body: { error: "bad_request" } };
      idleMinutes = o.web_idle_minutes;
    }
    let auto: boolean | null = null;
    if (o.other_account_auto !== undefined && o.other_account_auto !== null) {
      if (typeof o.other_account_auto !== "boolean") return { status: 400, body: { error: "bad_request" } };
      auto = o.other_account_auto;
    }
    let security: Partial<AccountSecurity> | null = null;
    if (o.security !== undefined && o.security !== null) {
      security = securityPatch(o.security);
      if (!security) return { status: 400, body: { error: "bad_request" } };
    }
    const { data, error } = await deps.rpc("asn_account_settings", { p_user: user.id, p_ai_wake_limit: limit, ...(auto === null ? {} : { p_other_account_auto: auto }), ...(security === null ? {} : { p_security: security }) });
    if (error) { console.error("account_settings", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    const idle = await deps.rpc("asn_account_web_idle", { p_user: user.id, p_minutes: idleMinutes });
    if (idle.error && idleMinutes !== null) { console.error("account_settings web_idle", idle.error); return { status: 500, body: { error: "internal" } }; }
    if (idle.error && idleMinutes === null) console.error("account_settings web_idle read", idle.error);
    const idleData = idle.error ? null : (idle.data as Record<string, unknown> | null);
    if (typeof idleData?.error === "string") return mapError(idleData.error);
    const stored = accountSecurity(d.security);
    return { status: 200, body: { ai_wake_limit: d.ai_wake_limit, ...(typeof d.other_account_auto === "boolean" ? { other_account_auto: d.other_account_auto } : {}), ...(typeof idleData?.web_idle_minutes === "number" ? { web_idle_minutes: idleData.web_idle_minutes } : {}), ...(stored ? { security: stored } : {}) } };
  }

  if (action === "account_device_prefs") {
    const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    let prefs: Record<string, unknown> | null = null;
    if (o.prefs !== undefined && o.prefs !== null) {
      prefs = cleanDevicePrefs(o.prefs);
      if (!prefs) return { status: 400, body: { error: "bad_request" } };
    }
    const { data, error } = await deps.rpc("asn_account_device_prefs", { p_user: user.id, p_prefs: prefs });
    if (error) { console.error("account_device_prefs", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: d?.stale === true ? { prefs: d.prefs ?? null, stale: true } : { prefs: d?.prefs ?? null }, ...savedNews(user.id, "device_prefs", d, d?.prefs) };
  }

  if (action === "account_chat_pins") {
    const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    let pins: Record<string, unknown> | null = null;
    if (o.pins !== undefined && o.pins !== null) {
      pins = cleanChatPins(o.pins);
      if (!pins) return { status: 400, body: { error: "bad_request" } };
    }
    const { data, error } = await deps.rpc("asn_account_chat_pins", { p_user: user.id, p_pins: pins });
    if (error) { console.error("account_chat_pins", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { pins: d?.pins ?? null, owner: user.id, ...(d?.stale === true && { stale: true }) }, ...savedNews(user.id, "chat_pins", d, d?.pins) };
  }

  if (action === "account_projects") {
    const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    let projects: ReturnType<typeof cleanProjects> = null;
    if (o.projects !== undefined && o.projects !== null) {
      projects = cleanProjects(o.projects);
      if (!projects) return { status: 400, body: { error: "bad_request" } };
    }
    const have = isStamp(o.have) ? o.have : null;
    const { data, error } = await deps.rpc("asn_account_projects", { p_user: user.id, p_projects: projects, p_have: have });
    if (error) { console.error("account_projects", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { projects: d?.projects ?? null, ...(typeof d?.owner === "string" && { owner: d.owner }), ...(d?.stale === true && { stale: true }), ...(d?.same === true && { same: true }) } };
  }

  if (action === "account_notice_prefs") {
    const o = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const write = o.topic !== undefined || o.level !== undefined;
    if (write && !(typeof o.topic === "string" && /^[a-z_]{1,32}$/.test(o.topic) && (o.level === "off" || o.level === "page" || o.level === "push"))) return { status: 400, body: { error: "bad_request" } };
    const { data, error } = await deps.rpc("asn_account_notice_prefs", { p_user: user.id, ...(write ? { p_topic: o.topic, p_level: o.level } : {}) });
    if (error) { console.error("account_notice_prefs", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { items: Array.isArray(d?.items) ? d.items : [] } };
  }

  if (action === "node_update_request") {
    const node = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).node : null;
    if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { status: 400, body: { error: "bad_request" } };
    const { data, error } = await deps.rpc("asn_update_request", { p_user: user.id, p_node: node });
    if (error) { console.error("node_update_request", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { ok: true, already: d?.already === true, state: d?.state } };
  }

  // 手機替自己帳號下的電腦「安裝並登入 Claude Code」（見 supabase/migrations/20261102140000_setup_requests.sql）：
  // 身分一定是登入憑證驗過的本人（上面已驗），節點金鑰（AI 視窗拿得到的）建立不了；對別人的節點一律 not_found
  // #933：多收種類（claude／codex／agy／grok，沒帶＝claude）與裝置碼型的請求本文、手機的設備簽章、發起手機的節點。
  // 這裡只檢查型別與長度，內容規則（欄位一致、到期時間、手機是本人的且有設備公鑰）在資料庫函式；簽章只在電腦本機驗
  if (action === "node_setup_request") {
    const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const node = b.node;
    if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { status: 400, body: { error: "bad_request" } };
    const kind = b.kind ?? "claude";
    if (typeof kind !== "string" || !["claude", "codex", "agy", "grok"].includes(kind)) return { status: 400, body: { error: "bad_request" } };
    // #1592：模式只有 install（安裝並登入，沒帶＝這個）與 relogin（只重新登入，電腦不會安裝任何東西）；重新登入只對 claude
    const mode = b.mode ?? "install";
    if (mode !== "install" && mode !== "relogin" && mode !== "relogin_phone") return { status: 400, body: { error: "bad_request" } };
    if ((mode === "relogin" || mode === "relogin_phone") && kind !== "claude") return { status: 400, body: { error: "bad_request" } };
    const opt = (v: unknown, re: RegExp, max: number) => v == null ? null : (typeof v === "string" && v.length <= max && re.test(v) ? v : undefined);
    const payload = opt(b.payload, /^[\x20-\x7e]+$/, 1024);
    const sig = opt(b.sig, /^[A-Za-z0-9_-]{86}$/, 86);
    const pNode = opt(b.p_node, NODE_ID_RE, 32);
    if (payload === undefined || sig === undefined || pNode === undefined) return { status: 400, body: { error: "bad_request" } };
    if (mode === "relogin_phone" && (payload === null || sig === null || pNode === null)) return { status: 400, body: { error: "bad_request" } };
    const args: Record<string, unknown> = { p_user: user.id, p_node: node };
    if (kind !== "claude" || payload !== null || sig !== null || pNode !== null) Object.assign(args, { p_kind: kind, p_payload: payload, p_sig: sig, p_p_node: pNode });
    // 只有 relogin 才多帶 p_mode：安裝照舊的呼叫形狀（資料庫的預設值就是 install），後台還沒有新函式時舊流程不受影響
    if (mode !== "install") Object.assign(args, { p_mode: mode });
    // #1593：請求若帶節點金鑰（手機本機帶的），用金鑰認出是哪支手機，登入網址就只送給它。身分只認金鑰解出的節點，body 自填的一律不收；
    // 節點是不是本人名下、有效的手機（不是電腦）由資料庫函式再檢查，不合格就不記；金鑰沒帶或認不出來＝照舊，不報錯
    if (kind === "claude" && typeof relayKey === "string" && relayKey.length >= 8 && relayKey.length <= 200) {
      const auth = await deps.rpc("asn_relay_auth", { p_key_hash: await deps.sha256Hex(relayKey) });
      const me = !auth.error && Array.isArray(auth.data) ? (auth.data[0] as { id?: unknown } | undefined) : undefined;
      if (typeof me?.id === "string" && NODE_ID_RE.test(me.id)) Object.assign(args, { p_requester_phone: me.id });
    }
    const { data, error } = await deps.rpc("asn_setup_request", args);
    if (error) { console.error("node_setup_request", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    // 這台已經有進行中的請求時，多帶那筆的種類（手機據此說「這台已經有一個進行中的請求」）
    const already = d?.already === true;
    return { status: 200, body: { ok: true, already, state: d?.state, ...(already && typeof d?.kind === "string" ? { kind: d.kind } : {}), ...(already && (d?.mode === "install" || d?.mode === "relogin" || d?.mode === "relogin_phone") ? { mode: d.mode } : {}) } };
  }

  // #933：手機取回電腦放的密文（本人；只回自己送出的那一筆；取一次就清）。
  if (action === "node_setup_code_fetch") {
    const rid = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).rid : null;
    if (typeof rid !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(rid)) return { status: 400, body: { error: "bad_request" } };
    const { data, error } = await deps.rpc("asn_setup_code_fetch", { p_user: user.id, p_rid: rid });
    if (error) { console.error("node_setup_code_fetch", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: d };
  }

  if (action === "node_device_key") {
    const node = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).node : null;
    if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { status: 400, body: { error: "bad_request" } };
    const { data, error } = await deps.rpc("asn_device_key_get", { p_user: user.id, p_node: node });
    if (error) { console.error("node_device_key", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (d?.error === "forbidden") return { status: 403, body: { error: "forbidden" } };
    if (d?.error === "no_key") return { status: 404, body: { error: "no_key" } };
    if (typeof d?.error === "string") return mapError(d.error);
    if (typeof d?.sign_pub !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(d.sign_pub)) return { status: 404, body: { error: "no_key" } };
    return { status: 200, body: { sign_pub: d.sign_pub, signed: d.signed === true } };
  }

  if (action === "node_setup_status") {
    const { data, error } = await deps.rpc("asn_setup_status", { p_user: user.id });
    if (error) { console.error("node_setup_status", error); return { status: 500, body: { error: "internal" } }; }
    return { status: 200, body: { nodes: Array.isArray(data) ? data : [] } };
  }

  if (action === "node_update_status") {
    const { data, error } = await deps.rpc("asn_update_status", { p_user: user.id });
    if (error) { console.error("node_update_status", error); return { status: 500, body: { error: "internal" } }; }
    return { status: 200, body: { nodes: Array.isArray(data) ? data : [] } };
  }

  // 雲端代理邀請（issue #13，migration 20261022050000_cloud_agent_invite.sql）：
  // 一律要登入憑證的本人（上面已驗過）；節點金鑰拿不到登入憑證，所以 AI 視窗與代理自己都做不了這三件事。
  // cloud_node_create 發新金鑰，只在這次回應裡出現一次，資料庫只存雜湊；list 不含任何金鑰；revoke 只動自己邀請建立的雲端代理。
  if (action === "cloud_node_create") {
    const name = cleanDisplayName(body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).name : null);
    if (name === null) return { status: 400, body: { error: "bad_request" } };
    const { key, bellTopic } = deps.newSecrets();
    const { data, error } = await deps.rpc("asn_cloud_node_create", {
      p_user: user.id, p_name: name, p_key_hash: await deps.sha256Hex(key), p_bell_topic: bellTopic,
    });
    if (error) { console.error("cloud_node_create", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { id: d.id, name: d.name, key } };
  }

  if (action === "cloud_node_list") {
    const { data, error } = await deps.rpc("asn_cloud_node_list", { p_user: user.id });
    if (error) { console.error("cloud_node_list", error); return { status: 500, body: { error: "internal" } }; }
    return { status: 200, body: { nodes: Array.isArray(data) ? data : [] } };
  }

  if (action === "cloud_node_revoke") {
    const node = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).node : null;
    if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { status: 400, body: { error: "bad_request" } };
    const { data, error } = await deps.rpc("asn_cloud_node_revoke", { p_user: user.id, p_node: node });
    if (error) { console.error("cloud_node_revoke", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { ok: true }, dropLink: { node } };
  }

  if (action === "cloud_node_rename") {
    const b = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const name = cleanDisplayName(b.name);
    if (typeof b.node !== "string" || !NODE_ID_RE.test(b.node) || name === null) return { status: 400, body: { error: "bad_request" } };
    const { data, error } = await deps.rpc("asn_cloud_node_rename", { p_user: user.id, p_node: b.node, p_name: name });
    if (error) { console.error("cloud_node_rename", error); return { status: 500, body: { error: "internal" } }; }
    const d = data as Record<string, unknown>;
    if (typeof d?.error === "string") return mapError(d.error);
    return { status: 200, body: { ok: true, name: d.name } };
  }

  return { status: 404, body: { error: "not_found" } };
}
