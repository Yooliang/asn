import { rpcMissing, type RpcFn } from "./account_me.ts";
import { UUID_RE } from "./id_format.ts";
import { WINDOW_SEP } from "./rooms.ts";

type Row = Record<string, unknown>;
type Body = Record<string, unknown>;

export const TIPS_WAIT_MS = 1500;
export const wantsTips = (v: unknown): boolean => v === "1" || v === 1;

export function tipVersions(v: unknown): number[] {
  if (typeof v !== "string") return [];
  const all = v.split(",").filter((s) => /^[1-9][0-9]{0,5}$/.test(s)).map(Number);
  return [...new Set(all)].slice(0, 10);
}

export async function askOrSkip(rpc: RpcFn, fn: string, args: Record<string, unknown>, waitMs: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), waitMs); });
  try {
    const got = await Promise.race([rpc(fn, args), late]);
    if (got === "late") { console.warn("mail_tips late", fn); return null; }
    if (!got.error) return got.data;
    if (!rpcMissing(got.error)) console.error("mail_tips failed", fn, (got.error as { code?: unknown }).code);
  } catch (e) {
    console.error("mail_tips threw", fn, e instanceof Error ? e.name : typeof e);
  } finally {
    clearTimeout(timer);
  }
  return null;
}

const isRows = (v: unknown): v is Row[] => Array.isArray(v);
const attach = (messages: Row[], by: unknown, key: string): Row[] => {
  if (!by || typeof by !== "object") return messages;
  const tips = by as Record<string, unknown>;
  return messages.map((m) => (Object.hasOwn(tips, String(m[key])) ? { ...m, tips: tips[String(m[key])] } : m));
};

export async function withTexts(rpc: RpcFn, body: Body, asked: unknown, waitMs = TIPS_WAIT_MS): Promise<Body> {
  const versions = tipVersions(asked);
  if (!versions.length) return body;
  const texts = await askOrSkip(rpc, "asn_relay_tip_texts", { p_versions: versions }, waitMs);
  return Array.isArray(texts) ? { ...body, tip_texts: texts } : body;
}

export async function withMailTips(rpc: RpcFn, nodeId: string, body: Body, asked: { tips?: unknown; tip_texts?: unknown }, waitMs = TIPS_WAIT_MS): Promise<Body> {
  if (!wantsTips(asked.tips) || !isRows(body.messages)) return body;
  const ids = body.messages.map((m) => m?.id).filter((v): v is string => typeof v === "string" && UUID_RE.test(v));
  const messages = ids.length ? attach(body.messages, await askOrSkip(rpc, "asn_relay_mail_tips", { p_node: nodeId, p_ids: ids }, waitMs), "id") : body.messages;
  return await withTexts(rpc, { ...body, messages }, asked.tip_texts, waitMs);
}

export async function withRoomTips(rpc: RpcFn, nodeId: string, body: Body, asked: { tips?: unknown; tip_texts?: unknown; room?: unknown; as_agent?: unknown }, waitMs = TIPS_WAIT_MS): Promise<Body> {
  if (!wantsTips(asked.tips) || !isRows(body.messages) || typeof asked.room !== "string" || typeof asked.as_agent !== "string" || !asked.as_agent) return body;
  const seqs = body.messages.filter((m) => m?.for_me === true && typeof m.seq === "number").map((m) => m.seq as number);
  const by = seqs.length ? await askOrSkip(rpc, "asn_relay_room_tips", { p_node: nodeId, p_member: nodeId + WINDOW_SEP + asked.as_agent, p_room: asked.room, p_seqs: seqs }, waitMs) : null;
  const mine = new Set(seqs);
  const messages = by ? body.messages.map((m) => (mine.has(m?.seq as number) ? attach([m], by, "seq")[0] : m)) : body.messages;
  return await withTexts(rpc, { ...body, messages }, asked.tip_texts, waitMs);
}

type Seat = Row & { id: string; messages: Row[] };

export async function withNodeTips<T extends Seat>(rpc: RpcFn, nodeId: string, room: string, views: T[], asked: { tips?: unknown }, waitMs = TIPS_WAIT_MS): Promise<T[]> {
  if (!wantsTips(asked.tips)) return views;
  const wanted = views.filter((v) => v.id.startsWith("p:")).map((v) => [v.id, v.messages.filter((m) => m?.for_me === true).map((m) => m.seq)] as const).filter(([, seqs]) => seqs.length);
  if (!wanted.length) return views;
  const by = await askOrSkip(rpc, "asn_relay_node_tips", { p_node: nodeId, p_room: room, p_want: Object.fromEntries(wanted) }, waitMs) as Record<string, unknown> | null;
  return by ? views.map((v) => ({ ...v, messages: attach(v.messages, by[v.id], "seq") })) : views;
}
