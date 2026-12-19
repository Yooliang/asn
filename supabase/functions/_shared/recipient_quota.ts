import { rpcMissing, type RpcFn } from "./account_me.ts";

export type RecipientQuota = { state: "ok" | "exhausted" | "stale" | "unknown"; window: string | null; resets_at: string | null; read_at: string | null };

const STATES = ["ok", "exhausted", "stale", "unknown"];
const UNKNOWN: RecipientQuota = { state: "unknown", window: null, resets_at: null, read_at: null };
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

export function parseRecipientQuota(data: unknown): RecipientQuota | null {
  if (data === null || data === undefined) return null;
  if (typeof data !== "object") return UNKNOWN;
  const d = data as Record<string, unknown>;
  if (typeof d.state !== "string" || !STATES.includes(d.state)) return UNKNOWN;
  return { state: d.state as RecipientQuota["state"], window: strOrNull(d.window), resets_at: strOrNull(d.resets_at), read_at: strOrNull(d.read_at) };
}

export async function recipientQuota(rpc: RpcFn, fromNode: string, msgId: string, timeoutMs = 1500): Promise<RecipientQuota | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), timeoutMs); });
  try {
    const got = await Promise.race([rpc("asn_relay_sent_quota", { p_from_node: fromNode, p_msg_id: msgId }), late]);
    if (got === "late") return null;
    const { data, error } = got;
    if (error) {
      if (!rpcMissing(error)) console.error("sent_quota", error);
      return rpcMissing(error) ? null : UNKNOWN;
    }
    return parseRecipientQuota(data);
  } catch (e) {
    console.error("sent_quota", e);
    return UNKNOWN;
  } finally {
    clearTimeout(timer);
  }
}

export function withRecipientQuota<T extends Record<string, unknown>>(body: T, quota: RecipientQuota | null): T | (T & { recipient_quota: RecipientQuota }) {
  return quota ? { ...body, recipient_quota: quota } : body;
}
