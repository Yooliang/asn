// 遠端切換 Claude 帳號（ASN 帳號管理）共用邏輯。設計與流程見 supabase/migrations/20261021040000_asn_account_switch.sql。
// 最後一道關在資料庫函式（擁有者限定、同租戶、對方 ASN 在線、email 在對方回報的清單裡、頻率）；
// 這裡負責：輸入整理與第一層格式檢查、動作分派、錯誤碼對應。
// 權杖絕不經過這裡：回報與指令都只有廠商、email、方案、是否使用中（Claude 另可選填剩餘額度四欄）；多餘欄位一律丟掉。

// deno-lint-ignore no-explicit-any
type Json = any;

import { recordAcct, recordBlocked } from "./auth_observe.ts";
import type { SigState } from "./owner_sign.ts";
import { contextPct as pctOrNull } from "./roster.ts";
import { clientIdArg } from "./send_client_id.ts";
import { rpcCall } from "./rpc_call.ts";
import type { LinkRef } from "./link_push.ts";
import { reasonCounts } from "./read_sync.ts";
import { NODE_ID_RE, UUID_RE } from "./id_format.ts";

export { NODE_ID_RE };
// 跟 ASN 的 normalize_email、資料庫的 asn_relay_acct_email_ok 同一條規則（小寫、一個 @、不含空白／控制字元／檔名禁用字元）
export const EMAIL_RE = /^[^@\s\p{Cc}/:*?"<>|\\]+@[^@\s\p{Cc}/:*?"<>|\\]+$/u;
export const MAX_ACCOUNTS = 20;
export const PLAN_MAX = 30;

export type AcctDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>, ref?: LinkRef) => Promise<void>;
  onSubLapsed?: (mailId: string) => void;
  askReport?: (node: string) => Promise<number | null>;
};
export type Reply = { status: number; body: Json };

const ERROR_TEXT: Record<string, string> = {
  forbidden: "只有使用者本人（擁有者設備）能遠端切換帳號",
  not_found: "找不到這台電腦（或這筆指令）",
  bad_request: "資料格式不對",
  bad_vendor: "這個服務的帳號還不能從這裡切換",
  bad_email: "email 格式不對",
  asn_offline: "對方電腦的 ASN 沒有在線，無法切換",
  unknown_account: "對方電腦的帳號庫裡沒有這個 email（請對方開著 ASN 讓清單更新）",
  busy: "對方電腦還有一個切換指令在處理中，請稍後再試",
  rate_limited: "這台電腦這個小時切換太多次了，稍後再試",
  taken: "對方電腦已經收到這個指令，請在那台按同意或不同意",
  done: "這個指令已經結束，不能取消",
  internal: "伺服器發生錯誤",
};
export const acctErrorText = (code: string) => ERROR_TEXT[code] ?? "操作失敗";
const STATUS: Record<string, number> = { forbidden: 403, not_found: 404, asn_offline: 409, unknown_account: 409, busy: 409, taken: 409, done: 409, rate_limited: 429, internal: 500 };
export const fail = (code: string): Reply => ({ status: STATUS[code] ?? 400, body: { error: code, detail: acctErrorText(code) } });

// email 整理：去頭尾空白、轉小寫；不合格回 null
export function cleanEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length >= 3 && e.length <= 120 && EMAIL_RE.test(e) ? e : null;
}

// 額度窗（#374 帳號列表）：name＝five_hour／weekly／w<分鐘數>；left_pct＝剩餘 0～100 整數；resets_at＝重置時間（可空）；read_at＝那台電腦讀到的時間
export type QuotaWindow = { name: string; left_pct: number; resets_at: string | null; read_at: string };
export type SubState = "active" | "lapsed" | "unknown";
const SUB_STATES = new Set<string>(["active", "lapsed", "unknown"]);
// 額度讀不到的原因（#3196）：只有「這台目前登入的那個 Claude 帳號」那一列、額度讀不到時才帶，只收這四個值
export type QuotaFail = "timeout" | "rate_limited" | "login_expired" | "unavailable";
const QUOTA_FAILS = new Set<string>(["timeout", "rate_limited", "login_expired", "unavailable"]);
export type ReportedAccount = { vendor: "claude" | "codex" | "grok" | "gemini" | "minimax" | "muse"; email: string; plan: string; current: boolean; extra?: true; login_failed?: true; login_incomplete?: true; sub_state?: SubState; usable_at?: string; quota_fail?: QuotaFail; quota_ok_at?: string; five_hour_pct?: number; weekly_pct?: number; reset_at?: string; five_reset_at?: string; week_reset_at?: string; at?: string; windows?: QuotaWindow[] };

// 剩餘額度（#228，全部選填）：five_hour_pct／weekly_pct 是 0～100 的剩餘百分比，reset_at 是重置時間，at 是那台電腦記下數字的時間。
// five_reset_at／week_reset_at（#374，選填）：兩條各自的重置時間（reset_at 是舊的、兩條共用一個，照收）。
// 只收 Claude。不合格的欄位單獨丟掉（不退回整份，免得額度壞掉拖累帳號清單）；沒有合格的百分比或沒有合格的 at 就整組不收。
const FUTURE_SLACK_MS = 10 * 60 * 1000;
function isoOrNull(v: unknown, maxFutureMs: number | null): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return null;
  if (maxFutureMs != null && t > Date.now() + maxFutureMs) return null;
  return new Date(t).toISOString();
}
export function parseQuota(a: Json): Pick<ReportedAccount, "five_hour_pct" | "weekly_pct" | "reset_at" | "five_reset_at" | "week_reset_at" | "at"> {
  const five = pctOrNull(a.five_hour_pct), week = pctOrNull(a.weekly_pct);
  const at = isoOrNull(a.at, FUTURE_SLACK_MS);
  if ((five == null && week == null) || at == null) return {};
  const reset = isoOrNull(a.reset_at, null);
  // 兩條各自的重置時間（#374）：只在那條的百分比也收了時才留
  const fiveReset = five != null ? isoOrNull(a.five_reset_at, null) : null;
  const weekReset = week != null ? isoOrNull(a.week_reset_at, null) : null;
  return {
    ...(five != null ? { five_hour_pct: five } : {}), ...(week != null ? { weekly_pct: week } : {}), ...(reset != null ? { reset_at: reset } : {}),
    ...(fiveReset != null ? { five_reset_at: fiveReset } : {}), ...(weekReset != null ? { week_reset_at: weekReset } : {}), at,
  };
}
// 新版的額度窗（#374）：只收 claude、codex、gemini（grok 一律不收；gemini 只收 five_hour、weekly，#1515）。壞掉的單窗丟掉，不退回整份；同名只留第一個；最多 4 個。
// 規則跟資料庫的 asn_relay_acct_windows_clean 相同（重置時間不丟窗、未來的讀取時間夾成現在，#1883）（那邊會再檢查一次，並把 Codex 的 w300／w10080 轉成 five_hour／weekly）。
export const MAX_WINDOWS = 4;
const WINDOW_NAME_RE = /^(five_hour|weekly|w[0-9]{1,6})$/;
// 重置時間的合理範圍（#524 審查）：「現在 −1 天」到「現在 +8 天」，超出就丟那一窗（不然一個 2099 年的值會把那一窗永遠鎖住）
export const RESET_PAST_MS = 24 * 60 * 60 * 1000;
export const RESET_FUTURE_MS = 8 * 24 * 60 * 60 * 1000;
export function resetInRange(iso: string, now = Date.now()): boolean {
  const t = Date.parse(iso);
  return t >= now - RESET_PAST_MS && t <= now + RESET_FUTURE_MS;
}
// 只收固定窗名的廠牌（資料庫的 asn_relay_acct_windows_clean 也擋同一份）；沒列的廠牌不限
const VENDOR_WINDOWS: Record<string, Set<string>> = {
  gemini: new Set(["five_hour", "weekly"]),
  minimax: new Set(["five_hour", "weekly"]),
  grok: new Set(["weekly"]),
  muse: new Set(["weekly"]),
};
export function parseWindows(v: unknown, now = Date.now()): QuotaWindow[] {
  if (!Array.isArray(v)) return [];
  const out: QuotaWindow[] = [];
  for (const w of v.slice(0, 16)) {
    if (out.length >= MAX_WINDOWS) break;
    if (!w || typeof w !== "object" || typeof w.name !== "string" || !WINDOW_NAME_RE.test(w.name)) continue;
    const left = pctOrNull(w.left_pct);
    // 讀取時間比現在晚的夾成現在（不丟，跟資料庫 asn_relay_acct_windows_clean 同一套；丟掉會讓新版整份取代把舊值當成「沒帶」刪掉）
    const read0 = isoOrNull(w.read_at, null);
    if (left == null || read0 == null) continue;
    const read = new Date(Math.min(Date.parse(read0), now)).toISOString();
    // 重置時間不看範圍（顯示端自己處理過期）；格式壞掉的才丟這一窗
    let reset: string | null = null;
    if (w.resets_at != null) {
      reset = isoOrNull(w.resets_at, null);
      if (reset == null) continue;
    }
    if (out.some((o) => o.name === w.name)) continue;
    out.push({ name: w.name, left_pct: left, resets_at: reset, read_at: read });
  }
  return out;
}
// 回報的清單：每筆只留 vendor／email／plan／current（claude 另可帶額度四欄；各廠牌另可帶 windows）；不合格的那一筆只丟那一筆（#2510，見下）
export const REPORT_VENDORS = new Set(["claude", "codex", "grok", "gemini", "minimax", "muse"]);
// 舊的 asn_relay_acct_report／relay.asn_accounts 不收 gemini、minimax（有一筆就整份退回），呼叫前要先拿掉（#1515）
export const LEGACY_VENDORS = new Set(["claude", "codex", "grok"]);
// 上次確認可用（#1512 C2）：只收 claude、UTC 到秒的 ISO 字串、在合理範圍內（2020 年以後、不超過現在 10 分鐘）；
// 不合格只丟掉這一欄、不退回整份（電腦時鐘不準不能害帳號回報整份被擋）
export const USABLE_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export function parseUsableAt(v: unknown, now = Date.now()): string | null {
  if (typeof v !== "string" || !USABLE_AT_RE.test(v)) return null;
  const t = Date.parse(v);
  if (Number.isNaN(t) || t < Date.UTC(2020, 0, 1) || t > now + 10 * 60_000) return null;
  // 日期本身要存在（例如 02-30 會被 Date.parse 進位成別天）：換回字串要一樣
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z") === v ? v : null;
}
// #2510：壞的那一個帳號只丟那一個、其餘照收（不整份退回）。名單本身不是陣列、超過 MAX_ACCOUNTS 個才整份退回（回 null）。
// 每一筆驗的規則與以前一個字不差，只是不合的那筆算「被丟掉」，原因代碼：not_object、bad_vendor、bad_email、bad_plan、bad_flag、bad_sub_state。
// dropped 的 id＝「廠牌/email」（清掉控制字元、最多 80 字），最多留 DROPPED_MAX 筆；reason 與資料庫的 asn_relay_acct_row_reason 同一組代碼。
export const DROPPED_MAX = 20;
export const DROPPED_ID_MAX = 80;
export type DroppedAccount = { id: string; reason: string };
export type ParsedReport = { accounts: ReportedAccount[]; dropped: DroppedAccount[]; dropped_total: number };
const droppedId = (a: Json): string => {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "";
  const s = `${typeof a.vendor === "string" ? a.vendor : ""}/${typeof a.email === "string" ? a.email : ""}`.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  return [...s].slice(0, DROPPED_ID_MAX).join("");
};
// 單一帳號：合規回 ReportedAccount，不合規回原因代碼字串
function parseAccount(a: Json): ReportedAccount | string {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "not_object";
  if (!REPORT_VENDORS.has(a.vendor)) return "bad_vendor";
  const email = cleanEmail(a.email);
  if (!email) return "bad_email";
  let plan = "";
  if (a.plan != null) {
    if (typeof a.plan !== "string" || Array.from(a.plan).length > PLAN_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(a.plan)) return "bad_plan";
    plan = a.plan.trim();
  }
  if (a.current != null && typeof a.current !== "boolean") return "bad_flag";
  // 登入失效、登入不完整（0.1.113）：不帶就當 false（輸出時不帶欄位）；型別不合算壞的那一筆
  if (a.login_failed != null && typeof a.login_failed !== "boolean") return "bad_flag";
  if (a.login_incomplete != null && typeof a.login_incomplete !== "boolean") return "bad_flag";
  // 訂閱狀態（#1646）：三值字串；不帶（或 null）就不輸出，資料庫沿用上次存的；值不合算壞的那一筆
  if (a.sub_state != null && (typeof a.sub_state !== "string" || !SUB_STATES.has(a.sub_state))) return "bad_sub_state";
  // 清完一窗都不剩就不帶 windows，讓資料庫退回舊四欄（#524 審查）
  const parsed = Array.isArray(a.windows) ? parseWindows(a.windows) : [];
  const allowed = VENDOR_WINDOWS[a.vendor];
  const cleaned = allowed ? parsed.filter((w) => allowed.has(w.name)) : parsed;
  const windows = cleaned.length ? { windows: cleaned } : {};
  const usable = a.vendor === "claude" ? parseUsableAt(a.usable_at) : null;
  // 額度讀不到的原因（#3196）：只收 claude；值不在四個白名單內就把這組欄位丟掉（不退回整列）；quota_ok_at 只在有 quota_fail 時才收，格式與範圍同 usable_at。
  // 「只在有問題時才帶，沒帶就是恢復」：資料庫每次整列覆寫，所以這裡不沿用上次的值
  const quotaFail = a.vendor === "claude" && typeof a.quota_fail === "string" && QUOTA_FAILS.has(a.quota_fail) ? (a.quota_fail as QuotaFail) : null;
  const quotaOkAt = quotaFail ? parseUsableAt(a.quota_ok_at) : null;
  // 額外帳號（只有 Claude）：不在這台的帳號庫，不能切換，所以不進舊表，只進帳號列表
  return { vendor: a.vendor, email, plan, current: a.current === true, ...(a.extra === true && a.vendor === "claude" ? { extra: true as const } : {}), ...(a.login_failed === true ? { login_failed: true as const } : {}), ...(a.login_incomplete === true ? { login_incomplete: true as const } : {}), ...(a.sub_state != null ? { sub_state: a.sub_state as SubState } : {}), ...(usable ? { usable_at: usable } : {}), ...(quotaFail ? { quota_fail: quotaFail, ...(quotaOkAt ? { quota_ok_at: quotaOkAt } : {}) } : {}), ...(a.vendor === "claude" ? parseQuota(a) : {}), ...windows };
}
export function parseReportEntries(b: Json): ParsedReport | null {
  if (!b || typeof b !== "object" || !Array.isArray(b.accounts) || b.accounts.length > MAX_ACCOUNTS) return null;
  const accounts: ReportedAccount[] = [];
  const dropped: DroppedAccount[] = [];
  let droppedTotal = 0;
  for (const a of b.accounts) {
    const r = parseAccount(a);
    if (typeof r === "string") {
      droppedTotal++;
      if (dropped.length < DROPPED_MAX) dropped.push({ id: droppedId(a), reason: r });
    } else accounts.push(r);
  }
  return { accounts, dropped, dropped_total: droppedTotal };
}
export const parseReport = (b: Json): ReportedAccount[] | null => parseReportEntries(b)?.accounts ?? null;

const SWITCH_VENDORS = ["claude", "grok", "codex", "minimax"] as const;
export type SwitchRequest = { node: string; vendor: typeof SWITCH_VENDORS[number]; email: string };
export function parseSwitch(b: Json): SwitchRequest | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "bad_request" };
  if (typeof b.node !== "string" || !NODE_ID_RE.test(b.node)) return { error: "bad_request" };
  const vendor = SWITCH_VENDORS.find((v) => v === b.vendor);
  if (!vendor) return { error: "bad_vendor" };
  const email = cleanEmail(b.email);
  if (!email) return { error: "bad_email" };
  return { node: b.node, vendor, email };
}

const call = rpcCall(fail);
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;

// 帳號列表（#374）：舊回報寫完後再寫一份到 relay.asn_user_accounts。失敗只記 log（不含 email），不影響 acct_report 的回覆。
// 回傳資料庫又丟掉的帳號（#2510；新資料庫才有，舊的沒有這兩個鍵＝空陣列）。
async function rosterReport(deps: AcctDeps, node: string, accounts: ReportedAccount[], complete: boolean): Promise<DroppedAccount[]> {
  try {
    const { data, error } = await deps.rpc("asn_relay_acct_roster_report", { p_node: node, p_accounts: accounts, p_complete: complete });
    if (error) {
      console.warn("asn_relay_acct_roster_report failed", node, error);
      return [];
    }
    if (data && typeof data === "object" && typeof data.error === "string") {
      if (data.error !== "not_claimed") console.warn("asn_relay_acct_roster_report", node, data.error);
      return [];
    }
    const skipped: Json[] = Array.isArray(data?.skipped) ? data.skipped : [];
    if (skipped.length) {
      console.info("asn_relay_acct_roster_report skipped", node, skipped.map((x) => `${x?.vendor}/${x?.window}:${x?.reason}`).join(","));
    }
    return dbDropped(data);
  } catch (e) {
    console.warn("asn_relay_acct_roster_report threw", node, e instanceof Error ? e.message : String(e));
    return [];
  }
}
// 回應多帶的兩個鍵（有丟才帶；沒丟的成功回應與改之前逐字相同，舊版電腦端只讀 ok／count）
const droppedBody = (d: DroppedAccount[]): Record<string, string[]> => (d.length ? { dropped: d.map((x) => x.id), dropped_reasons: d.map((x) => x.reason) } : {});
// 解析資料庫回的 dropped／dropped_reasons（資料庫回應，不是外來輸入：不是陣列就當沒有）
function dbDropped(d: Json): DroppedAccount[] {
  const ids: unknown = d?.dropped, reasons: unknown = d?.dropped_reasons;
  if (!Array.isArray(ids)) return [];
  return ids.filter((x): x is string => typeof x === "string").slice(0, DROPPED_MAX).map((id, i) => ({
    id: [...id].slice(0, DROPPED_ID_MAX).join(""),
    reason: Array.isArray(reasons) && typeof reasons[i] === "string" ? [...(reasons[i] as string)].slice(0, 30).join("") : "bad_entry",
  }));
}

// 節點金鑰的動作（relay 函式）：
//   acct_report／acct_switch_pending／acct_switch_result：ASN 回報自己的清單、取走自己的待辦、回報結果（只動得到金鑰所屬的節點）
//   acct_list／acct_switch／acct_switch_status：擁有者節點（SQL 判斷 role = 'owner'）看別台清單、送指令、查結果
//   acct_roster：本人的帳號列表（#374），一定要本人簽章，只回自己的；沒簽章不呼叫資料庫
// signedUser：本人簽章驗過的使用者 id（只有 acct_list／acct_switch 會收；手機節點是 member，靠簽章證明「這個節點與租戶都是這個人的」才准）。
// 沒簽章就不帶 p_signed_user，行為與以前完全相同（只有 role = owner 的節點准）。
// requireSigned（#500 ③，預設關）：後台旗標 ASN_REQUIRE_SIGNED_ACCT 開啟時，acct_list／acct_switch 沒有「驗證通過且 asn_user_owns_node 為真」的簽章一律 403，不呼叫原本的資料庫函式。
export const SIGNED_ONLY_DETAIL = "請在這台電腦登入本人帳號後再試";
/** 旗標值解析：只有恰好 "1" 才算開（未設定、空、0、false、true、前後有空白、打錯一律當關） */
export const requireSignedFlag = (v: string | null | undefined): boolean => v === "1";
export async function handleAcctAction(deps: AcctDeps, me: { id: string }, action: string, params: Json, signedUser: string | null = null, sigState: SigState = signedUser ? "valid" : "absent", requireSigned = false): Promise<Reply> {
  const signedArg = signedUser ? { p_signed_user: signedUser } : {};
  if (requireSigned && (action === "acct_list" || action === "acct_switch")) {
    const owns = signedUser ? await deps.rpc("asn_user_owns_node", { p_user: signedUser, p_node: me.id }) : null;
    if (owns && owns.error) {
      console.error("asn_user_owns_node", owns.error);
      return fail("internal");
    }
    if (!owns || owns.data !== true) {
      await recordBlocked(deps.rpc, { action, node: me.id, state: sigState, validNotOwner: !!owns }); // 只記次數，失敗不影響 403（#500 3b）
      return { status: 403, body: { ...fail("forbidden").body, detail: SIGNED_ONLY_DETAIL } };
    }
  }
  if (action === "acct_report") {
    // #2510：壞的那一個帳號只丟那一個（其餘照收、照回成功）；名單不是陣列或超過上限才整份退回
    const parsed = parseReportEntries(params);
    if (!parsed) return fail("bad_request");
    const { accounts } = parsed;
    // 全部都不合規（名單非空、收下的是空的）：不呼叫資料庫（不然會把這台已存的清單寫成空的），回成功並列出被丟的
    const sent = Array.isArray(params.accounts) ? params.accounts.length : 0;
    if (sent > 0 && accounts.length === 0) {
      console.warn("acct_report_dropped", me.id, { dropped_total: parsed.dropped_total, reasons: reasonCounts(parsed.dropped.map((x) => x.reason)), all_dropped: true });
      return { status: 200, body: { ok: true, count: 0, ...droppedBody(parsed.dropped) } };
    }
    // 舊的 asn_relay_acct_report 照舊（不帶 windows、拿掉 gemini，交給它的內容跟以前一模一樣）；gemini 只寫帳號列表
    const legacy = accounts.filter((a) => LEGACY_VENDORS.has(a.vendor) && !a.extra).map(({ windows: _w, ...rest }) => rest);
    // 送來的舊廠牌（claude、codex、grok）有東西、卻一筆不剩（全壞）：跳過舊的寫入，不然會把這台已存的清單整份寫成空的；帳號列表照常寫收下的
    const sentLegacy = params.accounts.some((a: Json) => a && typeof a === "object" && !Array.isArray(a) && LEGACY_VENDORS.has(a.vendor) && !a.extra);
    const skipLegacy = sentLegacy && legacy.length === 0;
    const r = skipLegacy ? { data: {} as Json } : await call(deps, "asn_relay_acct_report", { p_node: me.id, p_accounts: legacy });
    if (isReply(r)) return r;
    const rosterDropped = await rosterReport(deps, me.id, accounts, parsed.dropped_total === 0);
    const dropped = [...parsed.dropped, ...dbDropped(r.data), ...rosterDropped].slice(0, DROPPED_MAX);
    // 有丟的那一輪留一行 log：只記節點、筆數、原因代碼，絕不記 email 原文
    if (parsed.dropped_total + dbDropped(r.data).length + rosterDropped.length > 0) {
      console.warn("acct_report_dropped", me.id, { dropped_total: parsed.dropped_total + dbDropped(r.data).length + rosterDropped.length, reasons: reasonCounts(dropped.map((x) => x.reason)) });
    }
    // 訂閱失效通知（#1646 拆項 G／H）：信已由資料庫寄出，這裡敲門鈴、再推手機。舊資料庫函式沒有這兩欄＝什麼都不做；任何失敗只記 log，不影響回報結果
    try {
      const topics: unknown[] = Array.isArray(r.data?.bell_topics) ? r.data.bell_topics : [];
      for (const t of new Set<string>(topics.filter((x: unknown): x is string => typeof x === "string" && x.length > 0))) await deps.ring(t);
      const ids: unknown[] = Array.isArray(r.data?.mail_ids) ? r.data.mail_ids : [];
      for (const id of ids) if (typeof id === "string" && UUID_RE.test(id)) deps.onSubLapsed?.(id);
    } catch (e) {
      console.warn("sub_lapsed notice follow-up failed", e instanceof Error ? e.message : String(e));
    }
    return { status: 200, body: { ok: true, count: r.data?.count ?? accounts.length, ...droppedBody(dropped) } };
  }
  if (action === "acct_login_alert") {
    // 登入失效通知（0.1.113）：只寄給「這個節點自己的擁有者」，收件人與內文都由資料庫決定；這裡只收固定欄位，其餘（含錯誤原文）一律丟掉
    // computer（舊版 ASN 帶的電腦主機名稱）已不採用：通知裡的設備名由資料庫讀後台記的名字（#1881）；新版 ASN 不帶，舊版帶了仍照舊檢查格式
    const computer = typeof params?.computer === "string" ? params.computer : "";
    const email = params?.email == null ? null : cleanEmail(params.email);
    const timeouts = params?.timeouts == null ? 0 : params.timeouts;
    const lastAt = typeof params?.last_at === "string" && params.last_at.length <= 40 && !Number.isNaN(Date.parse(params.last_at)) ? new Date(params.last_at).toISOString() : null;
    if (Array.from(computer).length > 40 || /[\u0000-\u001f\u007f-\u009f]/.test(computer) || !lastAt || (params?.email != null && !email) || !Number.isInteger(timeouts) || timeouts < 0 || timeouts > 999) return fail("bad_request");
    const r = await call(deps, "asn_relay_login_alert", { p_node: me.id, p_computer: computer.trim(), p_last_at: lastAt, p_email: email, p_timeouts: timeouts });
    if (isReply(r)) return r;
    const bells: unknown[] = Array.isArray(r.data?.bell_topics) ? r.data.bell_topics : [r.data?.bell_topic];
    for (const t of new Set<string>(bells.filter((x: unknown): x is string => typeof x === "string" && x.length > 0))) await deps.ring(t);
    return { status: 200, body: { ok: true } };
  }
  if (action === "acct_roster") {
    // 帳號列表只給本人：沒簽章直接 forbidden，不呼叫資料庫
    if (!signedUser) return fail("forbidden");
    const r = await call(deps, "asn_relay_acct_roster", { p_actor: me.id, p_signed_user: signedUser });
    return isReply(r) ? r : { status: 200, body: r.data };
  }
  if (action === "acct_list") {
    if (typeof params?.node !== "string" || !NODE_ID_RE.test(params.node)) return fail("bad_request");
    const r = await call(deps, "asn_relay_acct_list", { p_actor: me.id, p_node: params.node, ...signedArg });
    if (isReply(r)) return r;
    await recordAcct(deps.rpc, { action, node: me.id, user: signedUser, state: sigState });
    const reached = params.ask === true ? await deps.askReport?.(params.node) ?? null : null;
    return { status: 200, body: reached === null ? r.data : { ...r.data, asked: reached > 0 } };
  }
  if (action === "acct_switch") {
    const req = parseSwitch(params);
    if ("error" in req) return fail(req.error);
    const args = { p_actor: me.id, p_node: req.node, p_vendor: req.vendor, p_email: req.email, ...signedArg };
    const r = await call(deps, "asn_relay_acct_switch", { ...args, ...clientIdArg(params.client_id) }, args);
    if (isReply(r)) return r;
    await deps.ring(r.data.bell_topic, {}, { cmd: "acct_switch" });
    await recordAcct(deps.rpc, { action, node: me.id, user: signedUser, state: sigState });
    return { status: 200, body: { id: r.data.id } };
  }
  if (action === "acct_switch_pending") {
    const r = await call(deps, "asn_relay_acct_switch_pending", { p_node: me.id, ...(params?.again === true ? { p_again: true } : {}) });
    return isReply(r) ? r : { status: 200, body: { requests: r.data?.requests ?? [] } };
  }
  if (action === "acct_switch_result") {
    const { id, status, detail } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || !["ok", "failed", "denied"].includes(status)) return fail("bad_request");
    const r = await call(deps, "asn_relay_acct_switch_result", {
      p_node: me.id, p_id: id, p_status: status, p_detail: typeof detail === "string" ? detail.slice(0, 300) : null,
    });
    return isReply(r) ? r : { status: 200, body: { ok: true } };
  }
  if (action === "acct_switch_status") {
    const ids = params?.ids;
    const list = Array.isArray(ids) ? ids : typeof ids === "string" ? ids.split(",") : null;
    if (!list || list.length < 1 || list.length > 20 || !list.every((i) => typeof i === "string" && UUID_RE.test(i))) return fail("bad_request");
    const r = await call(deps, "asn_relay_acct_switch_status", { p_actor: me.id, p_ids: list });
    return isReply(r) ? r : { status: 200, body: r.data };
  }
  if (action === "acct_switch_cancel") {
    const id = params?.id;
    if (typeof id !== "string" || !UUID_RE.test(id)) return fail("bad_request");
    const r = await call(deps, "asn_relay_acct_switch_cancel", { p_actor: me.id, p_id: id });
    return isReply(r) ? r : { status: 200, body: { ok: true } };
  }
  return { status: 404, body: { error: "not_found" } };
}
export const ACCT_ACTIONS = new Set(["acct_report", "acct_list", "acct_switch", "acct_switch_pending", "acct_switch_result", "acct_switch_status", "acct_switch_cancel", "acct_roster", "acct_login_alert"]);
