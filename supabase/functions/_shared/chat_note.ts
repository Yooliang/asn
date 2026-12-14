// 在一對一對話記一行系統小字（#3066，relay?action=chat_note，節點金鑰）。第一個使用者是換班的結果。
// 電腦端只給夥伴編號與代碼；寄件名、內文、kind、收件人由資料庫函式 asn_relay_chat_note 決定，節點一律是金鑰所屬的那一台。
// 代碼清單在資料庫（relay.chat_note_text），這裡只看格式，加代碼不用改。
// 回應：200 { ok, notify: sent | skipped | rate_limited | failed, id? }；400 bad_request、403 forbidden、404 not_found、500 internal。
// 不推播。舊後台沒有這個動作會回 404，電腦端記進 log、畫面照舊用本機記錄。

import { PARTNER_ID_RE } from "./partner_name.ts";

export type ChatNoteDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  ring: (topic: string) => Promise<void>;
};

const CODE_RE = /^[a-z_]{1,30}$/;
const STATUS: Record<string, number> = { bad_request: 400, forbidden: 403, not_found: 404 };

export async function handleChatNote(deps: ChatNoteDeps, node: string, raw: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const { partner_id, code } = o;
  if (typeof partner_id !== "string" || !PARTNER_ID_RE.test(partner_id) || typeof code !== "string" || !CODE_RE.test(code)) {
    return { status: 400, body: { error: "bad_request" } };
  }
  const { data, error } = await deps.rpc("asn_relay_chat_note", { p_node: node, p_partner_id: partner_id, p_code: code });
  if (error) {
    console.error(error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = (data ?? {}) as Record<string, unknown>;
  if (typeof d.error === "string") return { status: STATUS[d.error] ?? 400, body: { error: STATUS[d.error] ? d.error : "bad_request" } };
  const notify = typeof d.notify === "string" ? d.notify : "failed";
  if (notify !== "sent") console.warn("chat_note notify", node, notify);
  const topics = Array.isArray(d.bell_topics) ? d.bell_topics : [];
  for (const t of new Set(topics.filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await deps.ring(t);
  // id＝那則小字的編號（#3163）：電腦端回給下令的畫面，用來認出同一則。沒寄、舊函式沒帶就不放
  return { status: 200, body: { ok: true, notify, ...(notify === "sent" && typeof d.id === "string" ? { id: d.id } : {}) } };
}
