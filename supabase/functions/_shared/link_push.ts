import { withAttachments, withRoomAttachments } from "./attachments.ts";
import { signedRpc } from "./groups.ts";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";

export const LINK_FRAME_VERSION = 1;
export const LINK_BODY_FORMAT = 1;
export const LINK_FRAME_MAX = 256 * 1024;
export const LINK_PUSH_TIMEOUT_MS = 3000;

export type LinkRef = { mail: string } | { room: string; seq: number };
export type LinkFrame = { v: number; t: "msg"; seq: number; kind: "mail" | "room"; fmt: number; a: string; q?: Record<string, unknown>; b: Record<string, unknown> } | { v: number; t: "bell"; kind: "mail" | "room" };
export type LinkPushMessage = { v: number; op: "push"; nodes: string[]; frame: LinkFrame };
export type LinkPost = (tenant: string, message: LinkPushMessage, signal: AbortSignal) => Promise<boolean>;
export type LinkPushDeps = { room: RoomDeps; post: LinkPost; timeoutMs?: number };

type Item = { seq: number; mail?: Record<string, unknown>; room?: string; room_seq?: number };
type Taken = { node: string; tenant: string; user: string | null; items: Item[] };

const note = (what: string, node: string) => console.warn("link_push", what, node);
const kindOf = (item: Item): "mail" | "room" => item.mail ? "mail" : "room";

export const linkPushWanted = (payload: Record<string, unknown>, ref?: LinkRef): boolean => ref !== undefined || payload.kind === undefined;

function takeArgs(topic: string, ref?: LinkRef): Record<string, unknown> {
  if (!ref) return { p_topic: topic };
  return "mail" in ref ? { p_topic: topic, p_mail: ref.mail } : { p_topic: topic, p_room: ref.room, p_room_seq: ref.seq };
}

async function mailBody(deps: LinkPushDeps, item: Item): Promise<Record<string, unknown>> {
  return { messages: await withAttachments({ rpc: deps.room.rpc }, [item.mail]) };
}

async function roomBody(deps: LinkPushDeps, taken: Taken, item: Item): Promise<Record<string, unknown> | null> {
  if (!taken.user || !item.room || !item.room_seq) return null;
  const room = { ...deps.room, rpc: signedRpc(deps.room.rpc, taken.user) };
  const r = await handleNodeRoomAction(room, { id: taken.node }, "room_read", { room: item.room, since: item.room_seq - 1, limit: 1 });
  if (r.status !== 200 || r.body.messages?.[0]?.seq !== item.room_seq) return null;
  return { ...r.body, messages: await withRoomAttachments({ rpc: deps.room.rpc }, item.room, r.body.messages) };
}

async function frameOf(deps: LinkPushDeps, taken: Taken, item: Item): Promise<LinkFrame> {
  const kind = kindOf(item);
  const bell: LinkFrame = { v: LINK_FRAME_VERSION, t: "bell", kind };
  const b = item.mail ? await mailBody(deps, item) : await roomBody(deps, taken, item);
  if (!b) {
    note("read_failed", taken.node);
    return bell;
  }
  const head = { v: LINK_FRAME_VERSION, t: "msg" as const, seq: item.seq, kind, fmt: LINK_BODY_FORMAT };
  const frame: LinkFrame = item.mail ? { ...head, a: "inbox", b } : { ...head, a: "room_read", q: { room: item.room }, b };
  if (new TextEncoder().encode(JSON.stringify(frame)).length <= LINK_FRAME_MAX) return frame;
  note("too_large", taken.node);
  return bell;
}

async function postInTime(deps: LinkPushDeps, tenant: string, message: LinkPushMessage): Promise<"ok" | "push_failed" | "push_timeout"> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"push_timeout">((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve("push_timeout");
    }, deps.timeoutMs ?? LINK_PUSH_TIMEOUT_MS);
  });
  const sent = deps.post(tenant, message, stop.signal).then((ok) => ok ? "ok" as const : "push_failed" as const, () => "push_failed" as const);
  try {
    return await Promise.race([sent, late]);
  } finally {
    clearTimeout(timer);
  }
}

export async function pushLink(deps: LinkPushDeps, topic: string, ref?: LinkRef): Promise<void> {
  let node = "-";
  try {
    const { data, error } = await deps.room.rpc("asn_relay_link_take", takeArgs(topic, ref));
    if (error) return note("take_failed", node);
    const taken = data as Taken | null;
    if (!taken?.items?.length) return;
    node = taken.node;
    for (const item of taken.items) {
      const frame = await frameOf(deps, taken, item);
      const result = await postInTime(deps, taken.tenant, { v: LINK_FRAME_VERSION, op: "push", nodes: [node], frame });
      if (result !== "ok") return note(result, node);
    }
  } catch {
    note("failed", node);
  }
}
