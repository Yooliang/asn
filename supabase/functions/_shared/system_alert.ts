// #2449：節點往自己擁有者的群組寫一則系統告警（relay?action=system_alert，節點金鑰）。
// 用戶端只給群組、種類代碼，以及訊號、程式、細節三個短欄位；句子、前綴、設備名、時間、清理與限流都由資料庫函式 asn_relay_system_alert 決定。
// 不收附件、回信串、點名、寄件視窗名，也不走一般發言的路徑。
// 回應：
//  - 200 { ok, seq }
//  - 400 bad_request／bad_body／unknown_code、403 forbidden、429 rate_limited／room_rate_limited、500 internal
// 舊後台沒有這個動作會回 404 not_found。

import { ROOM_ID_RE } from "./id_format.ts";

export type SystemAlertDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  ring: (topic: string) => Promise<void>;
  afterPost?: (room: string, seq: number | null) => void;
};

const CODE_RE = /^[a-z_]{1,30}$/;
const FIELD_RAW_MAX = 2000; // 進資料庫前的粗上限；真正的長度上限與清理在資料庫函式

export type SystemAlertParams = { room: string; code: string; signal: string | null; program: string | null; detail: string | null };

const optional = (v: unknown): string | null | undefined => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > FIELD_RAW_MAX) return undefined;
  return v;
};

/** 只收 room、code、signal、program、detail；其餘欄位（含呼叫端給的時間）一律不看，時間由資料庫寫入 */
export function parseSystemAlert(b: unknown): SystemAlertParams | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>;
  if (typeof o.room !== "string" || !ROOM_ID_RE.test(o.room)) return null;
  if (typeof o.code !== "string" || !CODE_RE.test(o.code)) return null;
  const signal = optional(o.signal), program = optional(o.program), detail = optional(o.detail);
  if (signal === undefined || program === undefined || detail === undefined) return null;
  return { room: o.room, code: o.code, signal, program, detail };
}

const STATUS: Record<string, number> = {
  bad_request: 400,
  bad_body: 400,
  unknown_code: 400,
  forbidden: 403,
  rate_limited: 429,
  room_rate_limited: 429,
};

export async function handleSystemAlert(deps: SystemAlertDeps, node: string, raw: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const p = parseSystemAlert(raw);
  if (!p) return { status: 400, body: { error: "bad_request" } };
  const { data, error } = await deps.rpc("asn_relay_system_alert", {
    p_node: node, p_room: p.room, p_code: p.code, p_signal: p.signal, p_program: p.program, p_detail: p.detail,
  });
  if (error) {
    console.error(error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = (data ?? {}) as Record<string, unknown>;
  if (typeof d.error === "string") return { status: STATUS[d.error] ?? 400, body: { error: STATUS[d.error] ? d.error : "bad_request" } };
  const topics = Array.isArray(d.bell_topics) ? d.bell_topics : [];
  for (const t of new Set(topics.filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await deps.ring(t);
  const seq = typeof d.seq === "number" ? d.seq : null;
  deps.afterPost?.(p.room, seq);
  return { status: 200, body: { ok: true, seq } };
}
