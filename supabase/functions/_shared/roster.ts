// 機器橋回報的視窗名單（roster 動作）的整理：只取 name／status／cwd_label／engine，多餘欄位丟掉。
// engine＝這個視窗背後是哪家 AI（claude／codex／gemini／grok…）。格式不對或沒帶（舊版機器橋）就是 null，
// 不因此拒絕整份名單；detail（選填，最多 80 字）同理；資料庫那邊也有同樣的格式檢查（supabase/sql/19_roster_engine.sql）。

import { isReservedSender } from "./reserved_sender.ts";
import { renamesFromRoster, type WindowRename } from "./window_rename.ts";
import { PARTNER_ID_RE } from "./partner_name.ts";
export type RosterAgent = { name: unknown; status: unknown; cwd_label: unknown; engine: string | null; detail: string | null; context_pct: number | null; context_used: number | null; context_limit: number | null; mod_loaded: boolean | null; kind: string; receivable: boolean; model: string | null; hidden: boolean | null; active_at: number | null; elevated: true | null;
  partner_id?: string; pi_auth?: string; state_source?: string; progress_at?: number };

export const DETAIL_MAX = 80;
export const MODEL_MAX = 60;

/** 名單回報後要敲的門鈴：資料庫回 bell_topics（只有名單有變且過了頻率限制才有）；不是字串陣列或舊資料庫沒有＝空，最多 20 個 */
export function rosterBellTopics(data: unknown): string[] {
  const l = (data as { bell_topics?: unknown } | null)?.bell_topics;
  if (!Array.isArray(l)) return [];
  return [...new Set(l.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 100))].slice(0, 20);
}

/** #2498：資料庫丟掉的不合規名單條目（dropped）：字串陣列＝被丟掉那幾筆的原始名字，最多 20 筆、每筆最多 80 字。沒有或格式不對＝空（回應就不帶這個鍵） */
export { droppedNames as rosterDropped } from "./partners.ts";

// #2498：資料庫逐筆檢查的上限，照抄 supabase/migrations/20261128100000_roster_drop_bad_entry.sql（有守門測試比對，兩邊要一起改）
export const ROSTER_NAME_MAX = 60;
export const ROSTER_STATUS_MAX = 20;
export const ROSTER_CWD_LABEL_MAX = 80;

// 資料庫 ->> 取出的文字長度（char_length＝字元數）：字串＝本身；沒帶或 null＝空；數字／布林＝文字；物件／陣列＝jsonb 的文字輸出（逗號與冒號後有空白）
function jsonbText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  return jsonbRender(v);
}
function jsonbRender(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(jsonbRender).join(", ") + "]";
  if (v !== null && typeof v === "object") return "{" + Object.entries(v).map(([k, x]) => JSON.stringify(k) + ": " + jsonbRender(x)).join(", ") + "}";
  return JSON.stringify(v) ?? "null";
}

/** #2498：這一筆名單條目資料庫會不會收下（逐筆規則照抄 asn_relay_roster）：是物件、name 是 1～60 字的字串、status 至多 20 字、cwd_label 至多 80 字。不靠 dropped（dropped 最多只有 20 筆） */
export function rosterEntryAccepted(entry: unknown): boolean {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.name !== "string") return false;
  const n = [...e.name].length;
  if (n === 0 || n > ROSTER_NAME_MAX) return false;
  if ([...jsonbText(e.status)].length > ROSTER_STATUS_MAX) return false;
  if ([...jsonbText(e.cwd_label)].length > ROSTER_CWD_LABEL_MAX) return false;
  return true;
}

/** 只留資料庫會收下的條目 */
export function acceptedRosterAgents<T>(agents: T[]): T[] {
  return agents.filter(rosterEntryAccepted);
}

/** #2498：全部不合規＝上傳名單不是空的、資料庫有丟東西、而且一筆都沒收下（count 0，資料庫保留舊名單）。這時不能拿上傳的名字去改名或自動入群 */
export function rosterAllDropped(uploaded: number, dropped: string[], count: unknown): boolean {
  return uploaded > 0 && dropped.length > 0 && count === 0;
}

export type RosterGroupSync = { skip: boolean; renames: WindowRename[]; windows: string[]; skipLeave: boolean };

/**
 * #2498：名單回報後，群組那一邊（改名、自動入群／離開）該做什麼。
 * - 沒丟任何一筆：與改之前逐字相同（全部名字改名與自動入群，離開照常）。
 * - 全部不合規（上傳不空、dropped 有值、count 0；資料庫保留舊名單）：什麼都不做。
 * - 部分不合規（dropped 有值）：只用資料庫會收下的條目改名與自動入群；這一輪不做自動離開（skipLeave），下次全部合規再照常處理。
 * - 上傳空陣列 []：照舊（真的清空，離開照常）。
 * rawAgents＝上傳的原始名單；agents＝normalizeRosterAgents 之後的名單。
 */
export function planRosterGroupSync(rawAgents: Array<Record<string, unknown>>, agents: Array<{ name: unknown }>, dropped: string[], count: unknown, nodeId: string | null): RosterGroupSync {
  const names = (l: Array<{ name: unknown }>) => l.map((a) => a.name).filter((n: unknown): n is string => typeof n === "string");
  if (dropped.length === 0) return { skip: false, renames: renamesFromRoster(rawAgents, nodeId), windows: names(agents), skipLeave: false };
  if (rosterAllDropped(agents.length, dropped, count)) return { skip: true, renames: [], windows: [], skipLeave: true };
  return { skip: false, renames: renamesFromRoster(acceptedRosterAgents(rawAgents), nodeId), windows: names(acceptedRosterAgents(agents)), skipLeave: true };
}

// 上下文已用百分比：只收 0～100 的有限數字（四捨五入成整數），其餘＝null，不因此拒絕整份名單
export function contextPct(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : null;
}
export function contextCount(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 100000000 ? v : null;
}
function contextFields(a: Record<string, unknown> | null | undefined): Pick<RosterAgent, "context_pct" | "context_used" | "context_limit"> {
  const used = contextCount(a?.context_used);
  const limit = contextCount(a?.context_limit) || null;
  if ((a?.context_used != null && used === null) || (a?.context_limit != null && limit === null)) return { context_pct: null, context_used: null, context_limit: null };
  return { context_pct: contextPct(a?.context_pct), context_used: used, context_limit: limit };
}

export const ENGINE_RE = /^[a-z][a-z0-9_-]{0,19}$/;
export { PARTNER_ID_RE };

export function normalizeRosterAgents(agents: Array<Record<string, unknown>>, nodeId: string | null = null): RosterAgent[] {
  // 寄件名保留字檢查（見 reserved_sender.ts）：名字是保留的視窗不收進名單（只有這台自己的預設橋名放行）；其他視窗照常
  return agents.filter((a) => !(typeof a?.name === "string" && isReservedSender(a.name, nodeId))).map((a) => ({
    name: a?.name,
    status: a?.status ?? null,
    cwd_label: a?.cwd_label ?? null,
    engine: typeof a?.engine === "string" && ENGINE_RE.test(a.engine) ? a.engine : null,
    ...(typeof a?.state_source === "string" && ENGINE_RE.test(a.state_source) ? { state_source: a.state_source } : {}),
    ...(Number.isSafeInteger(a?.progress_at) && (a.progress_at as number) > 0 ? { progress_at: a.progress_at as number } : {}),
    detail: typeof a?.detail === "string" && a.detail.trim() ? [...a.detail.trim()].slice(0, DETAIL_MAX).join("") : null,
    ...contextFields(a),
    mod_loaded: typeof a?.mod_loaded === "boolean" ? a.mod_loaded : null,
    kind: typeof a?.kind === "string" && ENGINE_RE.test(a.kind) ? a.kind : "window",
    receivable: typeof a?.receivable === "boolean" ? a.receivable : true,
    model: typeof a?.model === "string" && a.model.trim() ? [...a.model.trim()].slice(0, MODEL_MAX).join("") : null,
    // 這個視窗目前是不是隱藏的（選填，只收布林；沒有視窗或舊版橋沒帶＝null）。前景／背景只代表視窗隱藏與否，與 ACP 通道無關
    hidden: typeof a?.hidden === "boolean" ? a.hidden : null,
    // 0.2 E2（#397）：橋回報的最後收信／忙碌時間（毫秒）：只收正整數；舊版橋沒帶或壞值＝null（資料庫只寫進夥伴的最後活動時間，未來的時間當現在）
    active_at: Number.isSafeInteger(a?.active_at) && (a.active_at as number) > 0 ? a.active_at as number : null,
    // 這個視窗是系統管理員身分開的、收發室轉不進去（#1634，電腦端 #1630／#1633 會送）：只收 true，其他一律 null。只是顯示用的資訊，不能拿來當權限判斷
    elevated: a?.elevated === true ? true : null,
    // #2479 看終端：電腦宣告這個視窗是哪位夥伴（p_ 加 20 個小寫十六進位字元）。只轉送、不判斷歸屬（資料庫存成宣告值，之後才核對）；
    // 沒帶或格式不對＝不帶這個鍵，舊資料庫、舊版橋的呼叫都不受影響
    ...(typeof a?.partner_id === "string" && PARTNER_ID_RE.test(a.partner_id) ? { partner_id: a.partner_id } : {}),
    ...(a?.pi_auth === "oauth" || a?.pi_auth === "api_key" ? { pi_auth: a.pi_auth } : {}),
  }));
}
