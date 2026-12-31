import { NODE_ID_RE, UUID_RE as UUID } from "./id_format.ts";
import { hasControl } from "./control_chars.ts";

export type BridgeNoticeDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  ring: (topic: string) => Promise<void>;
};

const MAX_BODY = 20000;
const MAX_AGENT = 200;

type BridgeNotice = { replyTo: string | null; body: string; to?: { node: string; agent: string | null } };

export function parseBridgeNotice(b: unknown): BridgeNotice | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const o = b as Record<string, unknown>;
  const replyTo = o.reply_to === undefined || o.reply_to === null || o.reply_to === "" ? null : o.reply_to;
  if (replyTo !== null && (typeof replyTo !== "string" || !UUID.test(replyTo))) return null;
  if (typeof o.body !== "string" || o.body.length < 1 || o.body.length > MAX_BODY) return null;
  if (o.to_node === undefined || o.to_node === null) return replyTo === null ? null : { replyTo, body: o.body };
  const agent = o.to_agent === undefined || o.to_agent === null || o.to_agent === "" ? null : o.to_agent;
  if (typeof o.to_node !== "string" || !NODE_ID_RE.test(o.to_node)) return null;
  if (agent !== null && (typeof agent !== "string" || agent.length > MAX_AGENT || hasControl(agent))) return null;
  return { replyTo, body: o.body, to: { node: o.to_node, agent } };
}

const STATUS: Record<string, number> = {
  bad_request: 400,
  bad_body: 400,
  forbidden: 403,
  cross_account: 409,
  no_origin: 422,
  is_notice: 422,
  not_sent: 422,
  rate_limited: 429,
};

export async function handleBridgeNotice(deps: BridgeNoticeDeps, node: string, raw: unknown): Promise<{ status: number; body: Record<string, unknown>; ownerMail?: string }> {
  const p = parseBridgeNotice(raw);
  if (!p) return { status: 400, body: { error: "bad_request" } };
  const { data, error } = await deps.rpc("asn_relay_send_bridge_notice", { p_node: node, p_reply_to: p.replyTo, p_body: p.body, ...(p.to && { p_to_node: p.to.node, p_to_agent: p.to.agent }) });
  if (error) {
    console.error(error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.send) console.warn("bridge_notice send", node, JSON.stringify(d.send));
  if (typeof d.error === "string") return { status: STATUS[d.error] ?? 400, body: { error: STATUS[d.error] ? d.error : "bad_request" } };
  const notify = typeof d.notify === "string" ? d.notify : "failed";
  if (notify !== "sent") console.warn("bridge_notice notify", node, notify);
  const topics = Array.isArray(d.bell_topics) ? d.bell_topics : [];
  for (const t of new Set(topics.filter((t: unknown): t is string => typeof t === "string" && t.length > 0))) await deps.ring(t);
  const id = typeof d.id === "string" ? d.id : undefined;
  return { status: 200, body: id ? { ok: true, notify, id } : { ok: true, notify }, ...(id && d.owner_mail === true && { ownerMail: id }) };
}
