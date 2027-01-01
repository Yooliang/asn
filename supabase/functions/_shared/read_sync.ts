// deno-lint-ignore no-explicit-any
type Json = any;
import { bellTopicsOf } from "./account_me.ts";
import type { Reply } from "./launch.ts";
import { type PairDeps, SYNC_BELL } from "./pairs.ts";
import { PARTNER_ID_RE as PARTNER_ID_KEY } from "./partner_name.ts";
import { hasControl } from "./control_chars.ts";

export const READ_SYNC_MAX_MARKS = 100;
const STATUS: Record<string, number> = { unauthorized: 401, forbidden: 403, rate_limited: 429, internal: 500 };
const TEXT: Record<string, string> = {
  unauthorized: "請先登入，才能同步已讀",
  forbidden: "只有使用者本人能同步已讀",
  rate_limited: "已讀記錄太多了",
  bad_request: "資料格式不對",
  internal: "伺服器發生錯誤",
};
const fail = (code: string): Reply => ({ status: STATUS[code] ?? 400, body: { error: code, detail: TEXT[code] ?? "操作失敗" } });

export type ReadMark = { key: string; at: number };

// 第一層格式檢查（不查資料庫）：marks 可省略或空陣列（只取回）；最多 100 筆；多餘欄位丟掉。
// #2511：壞的那一筆只丟那一筆、其餘照收（不整批退回）。名單本身不是陣列、超過 100 筆才整份退回。
// 每一筆驗的規則與以前一個字不差；dropped＝被丟掉那幾筆的原因代碼（依原順序，不含鍵的原文），
// 代碼與資料庫 asn_relay_read_sync 同一組：not_object、bad_key、bad_at。
export type ParsedReadSync = { marks: ReadMark[]; dropped: string[] };
export function parseReadSync(b: Json): ParsedReadSync | { error: string } {
  if (b == null) return { marks: [], dropped: [] };
  if (typeof b !== "object" || Array.isArray(b)) return { error: "bad_request" };
  const raw = b.marks ?? [];
  if (!Array.isArray(raw) || raw.length > READ_SYNC_MAX_MARKS) return { error: "bad_request" };
  const marks: ReadMark[] = [];
  const dropped: string[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object" || Array.isArray(m)) { dropped.push("not_object"); continue; }
    const { key, at } = m;
    if (typeof key !== "string" || key.length < 3 || key.length > 140 || hasControl(key)) { dropped.push("bad_key"); continue; }
    // #2479 B5：p_ 開頭是夥伴編號的專用寫法，格式不對的不可能對上任何夥伴（與資料庫 asn_relay_read_sync 同一條規則）
    if (key.startsWith("p_") && !PARTNER_ID_KEY.test(key)) { dropped.push("bad_key"); continue; }
    if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || at > 4102444800000) { dropped.push("bad_at"); continue; }
    marks.push({ key, at: Math.floor(at) });
  }
  return { marks, dropped };
}

// 解析資料庫回的 dropped（筆數）與 dropped_reasons（原因代碼）：資料庫回應，不是外來輸入；形狀不對就當沒有。用量回報（usage.ts）也用這兩支
export function dbDropped(d: Json): { count: number; reasons: string[] } {
  const n = d?.dropped, r = d?.dropped_reasons;
  const count = typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 0;
  const reasons = Array.isArray(r) ? r.filter((x): x is string => typeof x === "string").map((x) => [...x].slice(0, 30).join("")) : [];
  return { count, reasons };
}
export const reasonCounts = (rs: string[]): Record<string, number> => rs.reduce((m: Record<string, number>, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});

export async function requestReadSync(deps: Pick<PairDeps, "rpc" | "ring">, actor: string, raw: Json, signedUser: string | null): Promise<Reply> {
  if (!signedUser) return fail("unauthorized");
  const req = parseReadSync(raw);
  if ("error" in req) return fail(req.error);
  const { data, error } = await deps.rpc("asn_relay_read_sync", { p_actor: actor, p_signed_user: signedUser, p_marks: req.marks });
  if (error) {
    console.error("asn_relay_read_sync", error);
    return fail("internal");
  }
  if (data && typeof data === "object" && typeof data.error === "string") return fail(data.error);
  for (const t of bellTopicsOf({ bell_topics: data?.sync_topics })) await deps.ring(t, SYNC_BELL);
  const db = dbDropped(data);
  const reasons = [...req.dropped, ...db.reasons].slice(0, READ_SYNC_MAX_MARKS);
  const total = req.dropped.length + db.count;
  if (total > 0) console.warn("read_sync_dropped", actor, { dropped_total: total, reasons: reasonCounts(reasons) });
  // 有丟才多帶 dropped（筆數）與 dropped_reasons（原因代碼）；沒丟的成功回應與改之前逐字相同
  const extra = total > 0 ? { dropped: total, dropped_reasons: reasons } : {};
  return { status: 200, body: { ok: true, marks: data?.marks && typeof data.marks === "object" ? data.marks : {}, ...extra } };
}
