// 共用終端服務（mux）掛掉（#596 第 4 項）：驗證電腦端送來的內容。
// 節點一律取自金鑰；這裡只收中斷的夥伴數和有沒有自動接回。文字固定在資料庫函式。
// 夥伴數 0＝服務裡沒有夥伴（只通知「這台的終端服務停了」；舊的資料庫函式會回 bad_request，電腦端只記 log）。
import { optionalPartnerId } from "./partners.ts";

const COUNT_MAX = 100;

export type MuxDownNotice = { count: number; resumed: boolean };

export function parseMuxDownNotice(body: unknown): MuxDownNotice | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.count !== "number" || !Number.isInteger(b.count) || b.count < 0 || b.count > COUNT_MAX) return null;
  if (typeof b.resumed !== "boolean") return null;
  return { count: b.count, resumed: b.resumed };
}

const NAME_MAX = 64;

export type MuxResumeNotice = { count: number; resumed: number; failed: string[]; cause?: "reboot"; resumedNames?: string[]; reasons?: string[]; at?: string; renamed?: string[] };

const REBOOT_REASONS = ["login", "memory", "launch"];
const AT_PAST_MS = 24 * 3_600_000;
const AT_FUTURE_MS = 10 * 60_000;

function rebootExtras(b: Record<string, unknown>, resumed: number): Pick<MuxResumeNotice, "cause" | "resumedNames" | "reasons" | "at"> {
  if (b.cause !== "reboot") return {};
  const out: Pick<MuxResumeNotice, "cause" | "resumedNames" | "reasons" | "at"> = { cause: "reboot" };
  const names = b.resumed_names;
  if (Array.isArray(names) && names.length === resumed && names.every((n) => typeof n === "string" && n.length >= 1 && n.length <= NAME_MAX)) out.resumedNames = names as string[];
  const reasons = b.reasons;
  if (Array.isArray(reasons) && reasons.length <= REBOOT_REASONS.length * 2) {
    const kept = [...new Set(reasons.filter((r): r is string => typeof r === "string" && REBOOT_REASONS.includes(r)))];
    if (kept.length) out.reasons = kept;
  }
  const at = b.at;
  if (typeof at === "number" && Number.isFinite(at)) {
    const skew = at - Date.now();
    if (skew <= AT_FUTURE_MS && skew >= -AT_PAST_MS) out.at = new Date(at).toISOString();
  }
  return out;
}

function renamedExtra(b: Record<string, unknown>): Pick<MuxResumeNotice, "renamed"> {
  const names = b.renamed;
  if (!Array.isArray(names) || names.length > COUNT_MAX) return {};
  const kept = names.filter((n): n is string => typeof n === "string" && n.length >= 1 && n.length <= NAME_MAX);
  return kept.length ? { renamed: kept } : {};
}

export function parseMuxResumeNotice(body: unknown): MuxResumeNotice | null {
  const r = parseMuxResumeNoticeKeepGood(body);
  return r && r.dropped.length === 0 ? r.notice : null;
}

/** 被丟掉的名字最多回幾筆、每筆最多幾字（與 roster、partner_sync 的 dropped 相同） */
export const DROPPED_MAX = 20;
export const DROPPED_NAME_MAX = 80;

/**
 * 接回結果（#2506）：整份層級的檢查照舊（不是物件、人數不合、failed 不是陣列或超過上限、人數對不上）＝整份拒絕（回 null）；
 * failed 裡某個名字不合規（不是字串、空的、超過 64 字）＝只丟那一個名字、其餘照收。
 * 人數對得上是用原本的筆數算的，所以被丟的名字在 failed 裡以空字串占位：筆數不變、資料庫函式那邊的人數檢查照過，
 * 它清名字時本來就會把空的丟掉，所以通知裡不會出現占位。dropped 記被丟的原始名字（截 80 字、最多 20 筆、不是字串＝空字串）
 */
export function parseMuxResumeNoticeKeepGood(body: unknown): { notice: MuxResumeNotice; dropped: string[] } | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.count !== "number" || !Number.isInteger(b.count) || b.count < 1 || b.count > COUNT_MAX) return null;
  if (typeof b.resumed !== "number" || !Number.isInteger(b.resumed) || b.resumed < 0 || b.resumed > b.count) return null;
  if (!Array.isArray(b.failed) || b.failed.length > COUNT_MAX) return null;
  if (b.resumed + b.failed.length !== b.count) return null;
  const dropped: string[] = [];
  const failed = b.failed.map((n) => {
    if (typeof n === "string" && n.length >= 1 && n.length <= NAME_MAX) return n;
    if (dropped.length < DROPPED_MAX) dropped.push(typeof n === "string" ? [...n].slice(0, DROPPED_NAME_MAX).join("") : "");
    return "";
  });
  return { notice: { count: b.count, resumed: b.resumed, failed, ...rebootExtras(b, b.resumed), ...renamedExtra(b) }, dropped };
}

export type MuxResumeDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> };

/**
 * 動作 mux_resume_notice 的處理（#2506）：整份格式不對回 400；名字壞的只丟那一個，其餘照原本流程交給資料庫函式寄通知。
 * 名字全壞也照寄：人數與接回數仍然有效，通知會寫「斷了幾位、沒接回幾位」（沒有名字可列），使用者至少知道有夥伴接回失敗。
 * log 只記節點、筆數和原因代碼，不記名字。回應有丟才多一個 dropped；bellTopics 交給呼叫端響鈴
 */
export async function handleMuxResumeNotice(
  deps: MuxResumeDeps,
  me: { id: string },
  body: unknown,
): Promise<{ status: number; body: unknown; bellTopics: string[] }> {
  const parsed = parseMuxResumeNoticeKeepGood(body);
  if (!parsed) return { status: 400, body: { error: "bad_request" }, bellTopics: [] };
  const { notice: p, dropped } = parsed;
  if (dropped.length) console.info("mux_resume_notice dropped", me.id, dropped.length, "bad_name");
  const extra: Record<string, unknown> = p.cause
    ? { p_cause: p.cause, ...(p.resumedNames ? { p_resumed_names: p.resumedNames } : {}), ...(p.reasons ? { p_reasons: p.reasons } : {}), ...(p.at ? { p_at: p.at } : {}) }
    : {};
  if (p.renamed) extra.p_renamed = p.renamed;
  const { data, error } = await deps.rpc("asn_relay_mux_resume_notice", { p_node: me.id, p_count: p.count, p_resumed: p.resumed, p_failed: p.failed, ...extra });
  if (error) { console.error("mux_resume_notice rpc failed", me.id, (error as { code?: unknown } | null)?.code ?? "unknown"); return { status: 500, body: { error: "internal" }, bellTopics: [] }; }
  const d = data as { error?: string; notify?: string; bell_topics?: unknown } | null;
  if (d?.error === "forbidden") return { status: 403, body: { error: "forbidden" }, bellTopics: [] };
  if (d?.error) return { status: 400, body: { error: d.error }, bellTopics: [] };
  if (d?.notify === "failed" || d?.notify === "rate_limited") console.warn("mux_resume_notice notify", me.id, d.notify);
  const bellTopics = [...new Set<string>((Array.isArray(d?.bell_topics) ? d!.bell_topics : []).filter((t: unknown): t is string => typeof t === "string" && t.length > 0))];
  const ok = { ok: true, notify: d?.notify ?? "skipped" };
  return { status: 200, body: dropped.length ? { ...ok, dropped } : ok, bellTopics };
}

// 壓縮次數到了的交接通知（20261120200000_compact_notice.sql，#1852）：只收視窗名（或夥伴編號）、壓縮次數、結果種類、額度原因與剩餘百分比。
// 文字固定在資料庫函式；視窗名資料庫會再清一次，這裡先擋掉空白、過長與控制字元。
// remind_failed_retry（20261204130000_compact_notice_n.sql，#2705）：每一輪叫了、這次自動交接沒成功就寄一封（電腦端每一輪只叫一次，之後用量再快滿時會再叫它交接一次，沒有次數上限；信文不寫門檻數字，見 20261207100000_compact_notice_retry_no_number.sql（#2842）；信裡不寫失敗原因，後台不知道原因）；remind_failed 留給舊版電腦。
export const COMPACT_KINDS = ["auto", "auto_noshow", "remind_quota", "remind_unknown", "remind_no_balance", "remind_off", "remind_failed", "remind_failed_retry"] as const;
export type CompactKind = typeof COMPACT_KINDS[number];
/**
 * window：有帶 partner_id 時可以是 null（資料庫用那位夥伴目前的名字）；partner_id：選填，沒帶就沒有這個鍵。
 * n：電腦設定的「壓縮 N 次自動交接」的 N，選填，沒帶（舊版電腦）就沒有這個鍵；信裡教人取消勾選時寫它，不是實際壓縮的次數（count）。範圍由資料庫夾在 2～10
 */
export type CompactNotice = { window: string | null; count: number; kind: CompactKind; reason: string | null; pct: number | null; partner_id?: string; n?: number };

export function parseCompactNotice(body: unknown): CompactNotice | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const allowed = new Set(["window", "count", "kind", "reason", "pct", "partner_id", "n"]);
  if (!Object.keys(b).every((k) => allowed.has(k))) return null;
  const partner = optionalPartnerId(b.partner_id);
  if (partner === false) return null;
  const window = typeof b.window === "string" && b.window.trim().length >= 1 && b.window.length <= NAME_MAX && !/[\u0000-\u001f\u007f-\u009f]/.test(b.window) ? b.window.trim() : null;
  if (!window && !partner) return null;
  if (typeof b.count !== "number" || !Number.isInteger(b.count) || b.count < 1 || b.count > COUNT_MAX) return null;
  if (typeof b.kind !== "string" || !(COMPACT_KINDS as readonly string[]).includes(b.kind)) return null;
  const kind = b.kind as CompactKind;
  const pct = b.pct ?? null;
  if (pct !== null && (typeof pct !== "number" || !Number.isInteger(pct) || pct < 0 || pct > 100)) return null;
  const reason = b.reason ?? null;
  if (kind === "remind_quota") {
    if (reason !== "5 小時" && reason !== "每週") return null;
  } else if (reason !== null) return null;
  const n = b.n ?? null;
  if (n !== null && (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > COUNT_MAX)) return null;
  return { window, count: b.count, kind, reason: reason as string | null, pct: pct as number | null, ...(partner ? { partner_id: partner } : {}), ...(n !== null ? { n: n as number } : {}) };
}
