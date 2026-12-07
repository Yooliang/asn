// 視窗自己收信（#84）：inbox／ack 帶 agent=<視窗名> 時，只回／只 ack 寄給該視窗的信。
// 隔離靠兩層：這裡的格式檢查（agent 必填、不能空）＋ SQL（資料庫函式 asn_relay_inbox_agent／asn_relay_ack_agent，現行定義在 supabase/migrations/）裡 to_node＝呼叫者節點 且 to_agent＝該視窗名的精確比對。
// 沒帶 agent 的 inbox／ack 仍走原本的節點信箱（機器橋用），完全不變。
// #2479 B1：也可以帶 partner_id=<夥伴編號> 指定視窗。有帶就以編號為準（agent 不看）；沒帶＝上面的舊行為。
// 這個編號要是呼叫節點的夥伴，由 SQL 核對（20261130300000_inbox_partner_id.sql）；不是（含不存在）回 404 partner_not_found。
import { PARTNER_ID_RE } from "./partners.ts";
import { hasControl } from "./control_chars.ts";

export type AgentInboxDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 不叫 not_found：舊後台對不認得的動作回 not_found（同 partner_avatar.ts 的理由）
const NO_PARTNER = { status: 404, body: { error: "partner_not_found" } };
const refused = (data: unknown): boolean => (data as { error?: unknown } | null)?.error === "not_found";

// 視窗名：非空字串、不含控制字元、頭尾無空白、至多 100 字（與寄信時 to_agent 的截斷長度一致）；不合格回 null
export function parseAgentName(v: unknown): string | null {
  if (typeof v !== "string" || v.length < 1 || v.length > 100) return null;
  if (hasControl(v) || v.trim() !== v) return null;
  return v;
}

export async function handleAgentInbox(
  deps: AgentInboxDeps,
  me: { id: string },
  action: "inbox" | "inbox_peek" | "ack",
  agentRaw: unknown,
  body?: unknown,
  partnerRaw?: unknown, // 沒帶是 undefined 或 null（URLSearchParams.get 的缺值）
): Promise<{ status: number; body: unknown }> {
  const byPartner = partnerRaw !== undefined && partnerRaw !== null;
  if (byPartner && !(typeof partnerRaw === "string" && PARTNER_ID_RE.test(partnerRaw))) return { status: 400, body: { error: "bad_partner_id" } };
  const agent = byPartner ? null : parseAgentName(agentRaw);
  if (!byPartner && !agent) return { status: 400, body: { error: "bad_agent" } };
  // 沒帶編號時送給資料庫的參數與以前相同（資料庫還沒套新 migration 也照常收信）
  const who = byPartner ? { p_node: me.id, p_agent: null, p_partner_id: partnerRaw } : { p_node: me.id, p_agent: agent };
  if (action === "inbox") {
    const { data, error } = await deps.rpc("asn_relay_inbox_agent", who);
    if (error) { console.error(error); return { status: 500, body: { error: "internal" } }; }
    if (byPartner && refused(data)) return NO_PARTNER;
    return { status: 200, body: { messages: data } };
  }
  if (action === "inbox_peek") {
    // 只看不收（asn-cli recv --peek）：只呼叫唯讀的 asn_relay_inbox_peek，不 ack、不設 delivered_at
    const { data, error } = await deps.rpc("asn_relay_inbox_peek", who);
    if (error) { console.error(error); return { status: 500, body: { error: "internal" } }; }
    if (byPartner && refused(data)) return NO_PARTNER;
    return { status: 200, body: data };
  }
  const ids = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(ids) || ids.length > 100 || !ids.every((i) => typeof i === "string" && UUID.test(i))) {
    return { status: 400, body: { error: "bad_ids" } };
  }
  const { data, error } = await deps.rpc("asn_relay_ack_agent", { ...who, p_ids: ids });
  if (error) { console.error(error); return { status: 500, body: { error: "internal" } }; }
  if (byPartner && data === -1) return NO_PARTNER;
  return { status: 200, body: { acked: data } };
}
