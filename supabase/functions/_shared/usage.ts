// 無頭節點每小時用量回報（資料庫見 migrations/20261024100000_node_usage_hourly.sql）。
// usage_report：節點金鑰認證，只寫自己（節點由金鑰決定，body 不接受指定節點）；一次最多 48 筆，整批先檢查再寫。
// usage_list：只讀自己的，可帶 since（ISO 時間）；新的在前，最多 200 筆。
// deno-lint-ignore no-explicit-any
type Json = any;
import type { LaunchDeps, Reply } from "./launch.ts";

export const USAGE_ACTIONS = new Set(["usage_report", "usage_list"]);
export const USAGE_REPORT_MAX = 48;
export const USAGE_LIST_MAX = 200;
export const USAGE_FIELDS = [
  "input_tokens", "cache_read_tokens", "cache_creation_tokens", "output_tokens", "tasks_ok", "tasks_failed", "rounds",
] as const;
const HOUR_MS = 3600_000;
const MIN_HOUR_MS = Date.UTC(2020, 0, 1);

const STATUS: Record<string, number> = { forbidden: 403, internal: 500 };
const TEXT: Record<string, string> = {
  forbidden: "這個節點不能回報用量",
  bad_request: "資料格式不對",
  internal: "伺服器發生錯誤",
};
const fail = (code: string): Reply => ({ status: STATUS[code] ?? 400, body: { error: code, detail: TEXT[code] ?? "操作失敗" } });

export type UsageRow = { hour: string } & Record<(typeof USAGE_FIELDS)[number], number>;

// 第一層格式檢查（不查資料庫）：hour 要是整點的 ISO 時間（不得晚於現在一小時以上）；七個計數欄位都要是 0 以上的安全整數；多餘欄位（含 node）丟掉。
// #2512：壞的那一列只丟那一列、其餘照收（不整批退回）。rows 不是陣列、空、超過 48 筆才整份退回。
// 每一列驗的規則與以前一個字不差；dropped＝被丟掉那幾列的原因代碼（依原順序，不含任何欄位原文），
// 代碼與資料庫 asn_relay_usage_report 同一組、同一個判斷順序：not_object、bad_hour、bad_count。
export type ParsedUsageReport = { rows: UsageRow[]; dropped: string[] };
export function parseUsageReport(b: Json, now = Date.now()): ParsedUsageReport | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "bad_request" };
  const raw = b.rows;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > USAGE_REPORT_MAX) return { error: "bad_request" };
  const rows: UsageRow[] = [];
  const dropped: string[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object" || Array.isArray(r)) { dropped.push("not_object"); continue; }
    if (typeof r.hour !== "string" || r.hour.length > 40) { dropped.push("bad_hour"); continue; }
    const t = Date.parse(r.hour);
    if (!Number.isFinite(t) || t % HOUR_MS !== 0 || t < MIN_HOUR_MS || t > now + HOUR_MS) { dropped.push("bad_hour"); continue; }
    const row = { hour: new Date(t).toISOString() } as UsageRow;
    let countOk = true;
    for (const f of USAGE_FIELDS) {
      const v = r[f];
      if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v >= 1e15) { countOk = false; break; }
      row[f] = v;
    }
    if (!countOk) { dropped.push("bad_count"); continue; }
    rows.push(row);
  }
  return { rows, dropped };
}

// 解析資料庫回的 dropped（筆數）與 dropped_reasons（原因代碼）：資料庫回應，不是外來輸入；形狀不對就當沒有
function dbDropped(d: Json): { count: number; reasons: string[] } {
  const n = d?.dropped, r = d?.dropped_reasons;
  const count = typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 0;
  const reasons = Array.isArray(r) ? r.filter((x): x is string => typeof x === "string").map((x) => [...x].slice(0, 30).join("")) : [];
  return { count, reasons };
}
const reasonCounts = (rs: string[]): Record<string, number> => rs.reduce((m: Record<string, number>, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});

export function parseUsageList(params: Json): { since: string | null } | { error: string } {
  const s = params?.since;
  if (s == null || s === "") return { since: null };
  if (typeof s !== "string" || s.length > 40) return { error: "bad_request" };
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return { error: "bad_request" };
  return { since: new Date(t).toISOString() };
}

export async function handleUsageAction(deps: LaunchDeps, me: { id: string }, action: string, params: Json, now = Date.now()): Promise<Reply> {
  if (action === "usage_report") {
    const req = parseUsageReport(params, now);
    if ("error" in req) return fail(req.error);
    // 有丟才多帶 dropped（筆數）與 dropped_reasons（原因代碼）；沒丟的成功回應與改之前逐字相同
    const reply = (saved: number, db: { count: number; reasons: string[] }): Reply => {
      const reasons = [...req.dropped, ...db.reasons].slice(0, USAGE_REPORT_MAX);
      const total = req.dropped.length + db.count;
      if (total > 0) console.warn("usage_report_dropped", me.id, { dropped_total: total, reasons: reasonCounts(reasons) });
      return { status: 200, body: { ok: true, saved, ...(total > 0 ? { dropped: total, dropped_reasons: reasons } : {}) } };
    };
    // 全部都壞：沒有東西可寫，也不必打資料庫（資料庫對空名單回 bad_request）；節點已由金鑰認證過，回成功＋saved 0＋dropped
    if (req.rows.length === 0) return reply(0, { count: 0, reasons: [] });
    const { data, error } = await deps.rpc("asn_relay_usage_report", { p_node: me.id, p_rows: req.rows });
    if (error) {
      console.error("asn_relay_usage_report", error);
      return fail("internal");
    }
    if (data && typeof data === "object" && typeof data.error === "string") return fail(data.error);
    return reply(data?.saved ?? req.rows.length, dbDropped(data));
  }
  if (action === "usage_list") {
    const req = parseUsageList(params);
    if ("error" in req) return fail(req.error);
    const { data, error } = await deps.rpc("asn_relay_usage_list", { p_node: me.id, p_since: req.since, p_limit: USAGE_LIST_MAX });
    if (error) {
      console.error("asn_relay_usage_list", error);
      return fail("internal");
    }
    if (data && typeof data === "object" && typeof data.error === "string") return fail(data.error);
    return { status: 200, body: { rows: Array.isArray(data?.rows) ? data.rows.slice(0, USAGE_LIST_MAX) : [] } };
  }
  return fail("bad_request");
}
