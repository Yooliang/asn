import { withAttachments, withRoomAttachments } from "./attachments.ts";
import { signedRpc } from "./groups.ts";
import { type LinkFrame, type LinkInternalDeps, pushLink } from "./link_internal.ts";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";

export const LINK_BODY_FORMAT = 1;
export const LINK_FRAME_MAX = 255 * 1024;

export type LinkRef = { mail: string } | { room: string; seq: number; topics: string[] };
export type LinkPushDeps = { room: RoomDeps; link: LinkInternalDeps };

type Item = { seq: number; mail?: Record<string, unknown>; room?: string; room_seq?: number };
type Taken = { node: string; tenant: string; user: string | null; items: Item[] };
type Body = Record<string, unknown>;
type RoomReads = Map<string, Promise<Body | null>>;

const kindOf = (item: Item): "mail" | "room" => item.mail ? "mail" : "room";

export const linkPushWanted = (payload: Record<string, unknown>, ref?: LinkRef): boolean => ref !== undefined || payload.kind === undefined;

function takeArgs(topic: string, ref?: LinkRef): Record<string, unknown> {
  if (!ref) return { p_topics: [topic] };
  return "mail" in ref ? { p_topics: [topic], p_mail: ref.mail } : { p_topics: ref.topics, p_room: ref.room, p_room_seq: ref.seq };
}

async function mailBody(deps: LinkPushDeps, item: Item): Promise<Body> {
  return { messages: await withAttachments({ rpc: deps.room.rpc }, [item.mail]) };
}

async function roomBody(deps: LinkPushDeps, taken: Taken, item: Item): Promise<Body | null> {
  if (!taken.user || !item.room || !item.room_seq) return null;
  const room = { ...deps.room, rpc: signedRpc(deps.room.rpc, taken.user) };
  const r = await handleNodeRoomAction(room, { id: taken.node }, "room_read", { room: item.room, since: item.room_seq - 1, limit: 1 });
  if (r.status !== 200 || r.body.messages?.[0]?.seq !== item.room_seq) return null;
  return { ...r.body, messages: await withRoomAttachments({ rpc: deps.room.rpc }, item.room, r.body.messages) };
}

function roomBodyOnce(deps: LinkPushDeps, reads: RoomReads, taken: Taken, item: Item): Promise<Body | null> {
  const key = JSON.stringify([taken.tenant, taken.user, item.room, item.room_seq]);
  const body = reads.get(key) ?? roomBody(deps, taken, item);
  reads.set(key, body);
  return body;
}

async function frameOf(deps: LinkPushDeps, reads: RoomReads, taken: Taken, item: Item): Promise<LinkFrame> {
  const kind = kindOf(item);
  const bell: LinkFrame = { v: 1, t: "bell", kind };
  const b = item.mail ? await mailBody(deps, item) : await roomBodyOnce(deps, reads, taken, item);
  if (!b) {
    console.warn("link_push read_failed", taken.node);
    return bell;
  }
  const head = { v: 1 as const, t: "msg", seq: item.seq, kind, fmt: LINK_BODY_FORMAT };
  const frame: LinkFrame = item.mail ? { ...head, a: "inbox", b } : { ...head, a: "room_read", q: { room: item.room }, b };
  if (new TextEncoder().encode(JSON.stringify(frame)).length <= LINK_FRAME_MAX) return frame;
  console.warn("link_push too_large", taken.node);
  return bell;
}

async function pushItems(deps: LinkPushDeps, reads: RoomReads, taken: Taken): Promise<void> {
  for (const item of taken.items) {
    const reached = await pushLink(deps.link, taken.tenant, [taken.node], await frameOf(deps, reads, taken, item));
    if (reached === 0) return;
  }
}

export async function pushDownlink(deps: LinkPushDeps, topic: string, ref?: LinkRef): Promise<void> {
  try {
    const { data, error } = await deps.room.rpc("asn_relay_link_take", takeArgs(topic, ref));
    if (error) return console.warn("link_push take_failed");
    const reads: RoomReads = new Map();
    const done = await Promise.allSettled(((data ?? []) as Taken[]).map((taken) => pushItems(deps, reads, taken)));
    if (done.some((d) => d.status === "rejected")) console.warn("link_push failed");
  } catch {
    console.warn("link_push failed");
  }
}
