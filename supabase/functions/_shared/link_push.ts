import { withAttachments, withRoomAttachments } from "./attachments.ts";
import { signedRpc } from "./groups.ts";
import { type LinkFrame, type LinkInternalDeps, linkInternalEnabled, newsLink, pushLink } from "./link_internal.ts";
import { withMailTips } from "./mail_tips.ts";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";
import { webPinOn } from "./web_pin.ts";

export const LINK_BODY_FORMAT = 1;
export const LINK_FRAME_MAX = 255 * 1024;

export const LINK_COMMANDS = ["perm_req", "term_req", "secret_req", "acct_switch", "view_req", "fp_show", "partner_op", "launch", "screen_read"] as const;

export const LINK_ASKS = ["acct_ask", "presence_ask", "doing_ask"] as const;

export type LinkCommand = (typeof LINK_COMMANDS)[number];
export type LinkAsk = (typeof LINK_ASKS)[number];
export type LinkRef = { mail: string } | { room: string; seq: number; topics: string[] } | { cmd: LinkCommand };
export type LinkPushDeps = { room: RoomDeps; link: LinkInternalDeps };

export const LINK_NEWS_NODES_MAX = 200;

export type LinkNews = { kind: "roster" | "launchers" | "remote_update" } | { kind: "device_prefs" | "chat_pins"; rev: number } | { kind: "room_seen"; room: string; read_seq: number };
export const ROSTER_NEWS: LinkNews = { kind: "roster" };
export type NewsTo = { topics: string[] } | { from: string } | { user: string; from?: string };

type Item = { seq: number; mail?: Record<string, unknown>; room?: string; room_seq?: number };
type Taken = { node: string; tenant: string; user: string | null; items: Item[] };
type Body = Record<string, unknown>;
type RoomReads = Map<string, Promise<Body | null>>;

const kindOf = (item: Item): "mail" | "room" => item.mail ? "mail" : "room";

export const linkBellOnly = (payload: Record<string, unknown>, ref?: LinkRef): boolean => payload.kind === "mail" && ref === undefined;

export const linkPushWanted = (payload: Record<string, unknown>, ref?: LinkRef): boolean => (ref !== undefined && !("cmd" in ref)) || payload.kind === undefined;

export function linkCommandOf(payload: Record<string, unknown>, ref?: LinkRef): LinkCommand | undefined {
  if (ref && "cmd" in ref) return ref.cmd;
  return "node" in payload ? undefined : LINK_COMMANDS.find((kind) => kind === payload.kind);
}

function takeArgs(topic: string, ref: LinkRef | undefined, pinned: boolean): Record<string, unknown> {
  const pin = pinned ? { p_pin: true } : {};
  if (!ref || "cmd" in ref) return { p_topics: [topic], ...pin };
  return "mail" in ref ? { p_topics: [topic], p_mail: ref.mail, ...pin } : { p_topics: ref.topics, p_room: ref.room, p_room_seq: ref.seq, ...pin };
}

async function mailBody(deps: LinkPushDeps, node: string, item: Item): Promise<Body> {
  const messages = await withAttachments({ rpc: deps.room.rpc }, [item.mail]);
  return await withMailTips(deps.room.rpc, node, { messages }, { tips: "1" });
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
  const b = item.mail ? await mailBody(deps, taken.node, item) : await roomBodyOnce(deps, reads, taken, item);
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
    const { data, error } = await deps.room.rpc("asn_relay_link_take", takeArgs(topic, ref, webPinOn(deps.link.env)));
    if (error) return console.warn("link_push take_failed");
    if (ref && "mail" in ref && !data?.length) return await pushMailBell({ rpc: deps.room.rpc, link: deps.link }, topic);
    const reads: RoomReads = new Map();
    const done = await Promise.allSettled(((data ?? []) as Taken[]).map((taken) => pushItems(deps, reads, taken)));
    if (done.some((d) => d.status === "rejected")) console.warn("link_push failed");
  } catch {
    console.warn("link_push failed");
  }
}

export type CommandDeps = { rpc: RoomDeps["rpc"]; link: LinkInternalDeps };

async function commandTo(deps: CommandDeps, fn: string, args: Record<string, string>, frame: LinkFrame): Promise<number | null> {
  try {
    const { data, error } = await deps.rpc(fn, args);
    if (error) {
      console.warn("link_push target_failed");
      return null;
    }
    const target = data as { node: string; tenant: string } | null;
    return target && await pushLink(deps.link, target.tenant, [target.node], frame);
  } catch {
    console.warn("link_push cmd_failed");
    return null;
  }
}

export const cmdFrame = (kind: LinkCommand | LinkAsk): LinkFrame => ({ v: 1, t: "cmd", kind });

export async function pushCommand(deps: CommandDeps, topic: string, kind: LinkCommand): Promise<void> {
  await commandTo(deps, "asn_relay_link_cmd_target", { p_topic: topic }, cmdFrame(kind));
}

export async function askNode(deps: CommandDeps, node: string, kind: LinkAsk): Promise<number | null> {
  if (!linkInternalEnabled(deps.link.env)) return null;
  const ask = () => commandTo(deps, "asn_relay_link_cmd_node", { p_node: node }, cmdFrame(kind));
  const sent = await ask();
  return sent === 0 && kind === "presence_ask" ? await ask() : sent;
}

const newsArgs = (to: NewsTo): Record<string, unknown> =>
  "topics" in to ? { p_topics: to.topics } : { ...("user" in to ? { p_user: to.user } : {}), ...(to.from === undefined ? {} : { p_from: to.from }) };

type NewsNodes = { tenant: string; nodes: string[] }[];

const newsNodes = (deps: CommandDeps, to: NewsTo) => deps.rpc("asn_relay_link_news_nodes", { ...newsArgs(to), ...(webPinOn(deps.link.env) ? { p_pin: true } : {}) });

export async function newsReaches(deps: CommandDeps, user: string): Promise<boolean> {
  if (!linkInternalEnabled(deps.link.env)) return false;
  try {
    const { data, error } = await newsNodes(deps, { user });
    return !error && ((data ?? []) as NewsNodes).some((a) => a.nodes.length > 0);
  } catch {
    return false;
  }
}

async function toNewsNodes(deps: CommandDeps, to: NewsTo, push: (tenant: string, nodes: string[]) => Promise<number>): Promise<void> {
  try {
    const { data, error } = await newsNodes(deps, to);
    if (error) return console.warn("link_push news_failed");
    await Promise.all(((data ?? []) as NewsNodes).map((a) => push(a.tenant, a.nodes.slice(0, LINK_NEWS_NODES_MAX))));
  } catch {
    console.warn("link_push news_failed");
  }
}

export const pushNews = (deps: CommandDeps, to: NewsTo, news: LinkNews): Promise<void> =>
  toNewsNodes(deps, to, (tenant, nodes) => newsLink(deps.link, tenant, nodes, { v: 1, t: "bell", ...news }));

export async function pushMailBell(deps: CommandDeps, topic: string): Promise<void> {
  const bell: LinkFrame = { v: 1, t: "bell", kind: "mail" };
  const reached = await commandTo(deps, "asn_relay_link_cmd_target", { p_topic: topic }, bell);
  if (reached === null) await toNewsNodes(deps, { topics: [topic] }, (tenant, nodes) => pushLink(deps.link, tenant, nodes, bell));
}

export async function pushPrefsAgain(deps: CommandDeps, user: string): Promise<void> {
  try {
    const { data, error } = await deps.rpc("asn_account_device_prefs", { p_user: user, p_prefs: null });
    if (error) return console.warn("link_push prefs_failed");
    const rev = data?.prefs?.rev;
    if (typeof rev === "number") await pushNews(deps, { user }, { kind: "device_prefs", rev });
  } catch {
    console.warn("link_push prefs_failed");
  }
}
