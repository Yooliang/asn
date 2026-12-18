// 用量列（#2708）：電腦端回報每段對話的 token 用量，夾在夥伴同步（partner_sync）的 usage 欄位一起送來。
// 這個檔案做：格式整理（白名單、數字上限、壞的一列只丟那一列）。寫入規則在資料庫函式 asn_relay_partner_usage_put。
// 用量是附帶資料：整理失敗、後台寫入失敗都不能影響夥伴同步本身。

// 與 partners.ts 的 SESSION_RE 相同（不互相引用，避免循環）
const SESSION_RE = /^[A-Za-z0-9_-]{8,80}$/;

export interface PartnerUsageRow {
  /** 對話記錄檔 <session>.jsonl 的檔名（不含副檔名） */
  session_id: string;
  /** 新送出（輸入加快取建立） */
  new_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  sub_tokens: number;
  compact?: number | null;
  age_s: number;
  compact_limit?: number | null;
  compact_none?: boolean;
  custom_config?: boolean;
}

export const USAGE_ROWS_MAX = 100;
export const TOKENS_MAX = 1_000_000_000_000;
export const COMPACT_MAX = 100_000;
export const AGE_S_MAX = 604_800; // 7 天
/** 自動交接次數的範圍：與設定頁一致（app/src-tauri/src/bridge/compact.rs 的 N_MIN、N_MAX）；資料庫 asn_relay_partner_usage_put 也是 2～10 */
export const COMPACT_LIMIT_MIN = 2;
export const COMPACT_LIMIT_MAX = 10;

function num(v: unknown, max: number): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? Math.floor(v) : null;
}

/** 自動交接次數：整數且在設定頁範圍內才收（不取整：5.5 不是 5）；缺、null、不是數字、小數、超出範圍都回 null＝當沒有 */
function compactLimit(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= COMPACT_LIMIT_MIN && v <= COMPACT_LIMIT_MAX ? v : null;
}

/**
 * 整理 usage：不是陣列或超過 100 列＝整份不要（回 null，夥伴同步照常）；
 * 某一列壞（不是物件、對話編號格式不對、任何數字缺少／不是有限數字／超出上限）＝只丟那一列。
 * 只留白名單內的六個必填欄位、可缺的壓縮次數 compact（缺或 null＝這次不知道，帶 null）、兩個可選欄位 compact_limit 與 custom_config（不合格式只是這一欄當沒有，不丟那一列）。沒有任何好列＝回 null
 */
export function parsePartnerUsage(raw: unknown): PartnerUsageRow[] | null {
  if (!Array.isArray(raw) || raw.length > USAGE_ROWS_MAX) return null;
  const out: PartnerUsageRow[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.session_id !== "string" || !SESSION_RE.test(o.session_id)) continue;
    const new_tokens = num(o.new_tokens, TOKENS_MAX);
    const output_tokens = num(o.output_tokens, TOKENS_MAX);
    const cache_read_tokens = num(o.cache_read_tokens, TOKENS_MAX);
    const sub_tokens = num(o.sub_tokens, TOKENS_MAX);
    const compactMissing = o.compact === undefined || o.compact === null;
    const compact = compactMissing ? null : num(o.compact, COMPACT_MAX);
    const age_s = num(o.age_s, AGE_S_MAX);
    if (new_tokens === null || output_tokens === null || cache_read_tokens === null || sub_tokens === null || (!compactMissing && compact === null) || age_s === null) continue;
    const compact_limit = compactLimit(o.compact_limit);
    const custom_config = typeof o.custom_config === "boolean" ? o.custom_config : null;
    if (o.compact_none === true) {
      out.push({
        session_id: o.session_id, new_tokens, output_tokens, cache_read_tokens, sub_tokens, age_s, compact_none: true,
        ...(custom_config === null ? {} : { custom_config }),
      });
    } else {
      out.push({
        session_id: o.session_id, new_tokens, output_tokens, cache_read_tokens, sub_tokens, compact, age_s,
        ...(compact_limit === null ? {} : { compact_limit }), ...(custom_config === null ? {} : { custom_config }),
      });
    }
  }
  return out.length ? out : null;
}
