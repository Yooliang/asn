import type { LinkRef } from "./link_push.ts";
import { PARTNER_ID_RE } from "./partner_name.ts";

export type ChatNoteDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>, ref?: LinkRef) => Promise<void>;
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
  for (const t of new Set(topics.filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await deps.ring(t, {}, typeof d.id === "string" ? { mail: d.id } : undefined);
  return { status: 200, body: { ok: true, notify, ...(notify === "sent" && typeof d.id === "string" ? { id: d.id } : {}) } };
}
