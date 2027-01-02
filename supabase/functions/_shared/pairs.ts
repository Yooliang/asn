import { bindAttachments, prepareAttachments, type Rpc } from "./attachments.ts";
import { expectsReplyArgs } from "./expects_reply.ts";
import { NODE_ID_RE, ROOM_ID_RE } from "./id_format.ts";
import { PARTNER_ID_RE } from "./partner_name.ts";
import { agentOf, BODY_MAX, type Reply, replySeq, statusOfError } from "./rooms.ts";
import { rpcCall } from "./rpc_call.ts";
import { recipientQuota, withRecipientQuota } from "./recipient_quota.ts";
import { parseClientId } from "./send_client_id.ts";

// deno-lint-ignore no-explicit-any
type Json = any;

export const PAIR_ROOM_RE = /^dm-[0-9a-f]{20}$/;
export const PAIR_ONLY_ACTIONS = new Set(["pair_open", "room_delivered", "room_ack"]);
export const SYNC_BELL = { kind: "sync" };
export const ACK_MAX = 100;

export type PairDeps = {
  rpc: Rpc;
  ring: (topic: string, payload?: Record<string, unknown>) => Promise<void>;
  wakeBell: Record<string, unknown>;
  signedUser: string | null;
  push?: () => void;
};

export const isPairCall = (action: string, params: Json): boolean =>
  PAIR_ONLY_ACTIONS.has(action) || ((action === "room_post" || action === "room_read") && typeof params?.room === "string" && PAIR_ROOM_RE.test(params.room));

const err = (status: number, error: string): Reply => ({ status, body: { error } });
const yes = (v: unknown) => v === true || v === "1";
const seqOf = (v: unknown): number | null | "bad" => {
  if (v === undefined || v === null) return null;
  const n = typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : "bad";
};

const STATUS: Record<string, number> = { internal: 500, same_identity: 409, not_receivable: 409 };
const call = rpcCall<Reply>((code) => err(STATUS[code] ?? statusOfError(code), code));
const failed = (r: { data: Json } | Reply): r is Reply => "status" in r;

const ringAll = (deps: PairDeps, topics: unknown, payload: Record<string, unknown>) =>
  Promise.all((Array.isArray(topics) ? topics : []).map((t: string) => deps.ring(t, payload)));

type Who = { p_node: string; p_label: string | null; p_signed_user: string | null };

async function open(deps: PairDeps, who: Who, params: Json): Promise<Reply> {
  const person = params.person === true;
  const partner = params.partner_id ?? null;
  const node = params.node ?? null;
  const label = params.agent ?? null;
  if ([person, partner !== null, node !== null].filter(Boolean).length !== 1) return err(400, "bad_request");
  if (partner !== null && (typeof partner !== "string" || !PARTNER_ID_RE.test(partner))) return err(400, "bad_partner_id");
  if (node !== null && (typeof node !== "string" || !(NODE_ID_RE.test(node) || /^u:[0-9a-f]{12}$/.test(node)))) return err(400, "bad_request");
  if (label !== null && (typeof label !== "string" || label.length > 60 || label.includes("~"))) return err(400, "bad_agent");
  const r = await call(deps, "asn_relay_pair_open", { ...who, p_peer_person: person, p_peer_partner: partner, p_peer_node: node, p_peer_label: label });
  if (failed(r)) return r.body.error === "dm_rooms_off" ? err(404, "not_found") : r;
  return { status: 200, body: r.data };
}

async function sentAttachments(deps: PairDeps, node: string, ids: string[], room: string, seq: number): Promise<string[]> {
  if (!ids.length) return [];
  await bindAttachments(deps, node, ids, { room, seq });
  const { data, error } = await deps.rpc("asn_relay_pair_sent", { p_node: node, p_client_id: null, p_room: room, p_seq: seq, p_attachments: ids });
  if (error) {
    console.error("asn_relay_pair_sent", error);
    return ids;
  }
  return Array.isArray(data?.missing) ? data.missing : [];
}

const posted = (d: Json, missing: string[]): Reply => ({
  status: 200,
  body: { room: d.room, seq: d.seq ?? 0, id: d.id, mentions: [], ...(d.duplicate === true ? { duplicate: true } : {}), ...(missing.length ? { attachments_missing: missing } : {}) },
});

async function post(deps: PairDeps, who: Who, params: Json): Promise<Reply> {
  const body = params.body;
  if (typeof body !== "string" || body.length < 1 || body.length > BODY_MAX) return err(400, "bad_body");
  const er = expectsReplyArgs(params.expects_reply);
  if (!er) return err(400, "bad_expects_reply");
  const cid = parseClientId(params.client_id);
  if (!cid.ok) return err(400, "bad_client_id");
  const att = await prepareAttachments(deps, who.p_node, params.attachment_ids);
  if (!att.ok) {
    if (cid.id === null || !Array.isArray(params.attachment_ids)) return att.reply;
    const { data } = await deps.rpc("asn_relay_pair_sent", { p_node: who.p_node, p_client_id: cid.id, p_room: null, p_seq: null, p_attachments: null });
    if (typeof data?.seq !== "number") return att.reply;
    return posted({ ...data, duplicate: true }, await sentAttachments(deps, who.p_node, params.attachment_ids, data.room, data.seq));
  }
  const r = await call(deps, "asn_relay_pair_post", {
    ...who, p_room: params.room, p_body: body, p_reply_to_seq: replySeq(params.reply_to_seq ?? params.reply_to),
    p_client_id: cid.id, p_voice: params.voice === true, ...er,
  });
  if (failed(r)) return r;
  const missing = typeof r.data.seq === "number" ? await sentAttachments(deps, who.p_node, att.ids, r.data.room, r.data.seq) : [];
  if (r.data.duplicate !== true) {
    await ringAll(deps, r.data.bell_topics, deps.wakeBell);
    await ringAll(deps, r.data.sync_topics, SYNC_BELL);
    if (r.data.push === true) deps.push?.();
  }
  const reply = posted(r.data, missing);
  if (r.data.duplicate === true || typeof r.data.id !== "string") return reply;
  return { ...reply, body: withRecipientQuota(reply.body, await recipientQuota(deps.rpc, who.p_node, r.data.id)) };
}

async function read(deps: PairDeps, who: Who, params: Json): Promise<Reply> {
  const since = seqOf(params.since), limit = seqOf(params.limit);
  if (since === "bad" || limit === "bad") return err(400, "bad_request");
  const r = await call(deps, "asn_relay_pair_read", {
    ...who, p_room: params.room, p_since: since, p_limit: limit, p_tail: yes(params.tail),
    p_mark: yes(params.mark) ? true : params.mark === false || params.mark === "0" ? false : null, p_pending: yes(params.pending),
  });
  if (failed(r)) return r;
  const { sync_topics, ...body } = r.data;
  await ringAll(deps, sync_topics, SYNC_BELL);
  return { status: 200, body };
}

async function delivered(deps: PairDeps, who: Who, params: Json): Promise<Reply> {
  const upto = seqOf(params.upto);
  if (upto === null || upto === "bad") return err(400, "bad_request");
  const r = await call(deps, "asn_relay_room_delivered", { ...who, p_room: params.room, p_upto: upto });
  return failed(r) ? r : { status: 200, body: r.data };
}

async function ack(deps: PairDeps, who: Who, params: Json): Promise<Reply> {
  const upto = seqOf(params.upto);
  const raw = params.seqs ?? [];
  if (upto === "bad" || !Array.isArray(raw) || raw.length > ACK_MAX) return err(400, "bad_request");
  const seqs = raw.filter((s: unknown) => typeof s === "number" && Number.isSafeInteger(s) && s > 0);
  if (seqs.length === 0 && upto === null) return err(400, "bad_request");
  const dropped = raw.length - seqs.length;
  const r = await call(deps, "asn_relay_room_ack", { ...who, p_room: params.room, p_seqs: seqs, p_upto: upto });
  if (failed(r)) return r;
  const { sync_topics, ...body } = r.data;
  await ringAll(deps, sync_topics, SYNC_BELL);
  return { status: 200, body: { ...body, ...(dropped ? { dropped } : {}) } };
}

export async function handlePairAction(deps: PairDeps, me: { id: string }, action: string, params: Json): Promise<Reply> {
  const agent = agentOf(params, me);
  if (agent === false) return err(400, "bad_agent");
  const who: Who = { p_node: me.id, p_label: agent, p_signed_user: deps.signedUser };
  if (action === "pair_open") return await open(deps, who, params);
  if (typeof params?.room !== "string" || !ROOM_ID_RE.test(params.room)) return err(400, "bad_request");
  if (action === "room_post") return await post(deps, who, params);
  if (action === "room_read") return await read(deps, who, params);
  if (action === "room_delivered") return await delivered(deps, who, params);
  if (action === "room_ack") return await ack(deps, who, params);
  return err(404, "not_found");
}
