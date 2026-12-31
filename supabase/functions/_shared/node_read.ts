import { withRoomAttachments } from "./attachments.ts";
import { signedRpc } from "./groups.ts";
import { ROOM_ID_RE } from "./id_format.ts";
import { withNodeTips, withTexts } from "./mail_tips.ts";
import { handleNodeRoomAction, type Reply, type RoomDeps, statusOfError } from "./rooms.ts";

// deno-lint-ignore no-explicit-any
type Json = any;
type Message = Record<string, unknown> & { seq: number };
type View = Record<string, unknown> & { id: string; agent?: string; messages: Message[] };

export const isNodeRead = (action: string | null, params: Json): boolean =>
  action === "room_read" && (params?.by_node === true || params?.by_node === "1") && typeof params.room === "string" && ROOM_ID_RE.test(params.room);

export function splitViews(views: View[]): { messages: Message[]; views: View[] } {
  const copies = new Map<number, Message[]>();
  for (const v of views) for (const m of v.messages) copies.set(m.seq, [...(copies.get(m.seq) ?? []), m]);
  const shared = new Map<number, Message>();
  for (const [seq, all] of copies) {
    const same = Object.entries(all[0]).filter(([k, value]) => all.every((m) => k in m && JSON.stringify(m[k]) === JSON.stringify(value)));
    shared.set(seq, { ...Object.fromEntries(same), seq });
  }
  const own = (m: Message): Message => ({ seq: m.seq, ...Object.fromEntries(Object.entries(m).filter(([k]) => !(k in shared.get(m.seq)!))) });
  return {
    messages: [...shared.values()].sort((a, b) => a.seq - b.seq),
    views: views.map((v) => ({ ...v, messages: v.messages.map(own) })),
  };
}

async function wakeOf(deps: RoomDeps, node: string, signed: string | null, params: Json, view: View): Promise<View | null> {
  const rpc = signed && view.id.startsWith("u:") ? signedRpc(deps.rpc, signed) : deps.rpc;
  const seat: RoomDeps = { ...deps, rpc: (fn, args) => fn === "asn_relay_room_read" ? Promise.resolve({ data: view, error: null }) : rpc(fn, args) };
  const r = await handleNodeRoomAction(seat, { id: node }, "room_read", { room: params.room, since: params.since, ...(view.agent ? { as_agent: view.agent } : {}) });
  return r.status === 200 ? { ...view, messages: r.body.messages } : null;
}

const count = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
};

export async function handleNodeRead(deps: RoomDeps, me: { id: string }, signed: string | null, params: Json): Promise<Reply | null> {
  const { data, error } = await deps.rpc("asn_relay_node_read", {
    p_node: me.id, p_signed_user: signed, p_room: params.room, p_since: count(params.since), p_limit: count(params.limit),
  });
  if (error) {
    console.error("asn_relay_node_read", error);
    return { status: 500, body: { error: "internal" } };
  }
  if (data.error === "dm_rooms_off") return null;
  if (data.error) return { status: statusOfError(data.error), body: { error: data.error } };
  const skipped: Json[] = data.skipped ?? [];
  let views: View[] = data.views;
  if (data.kind !== "pair") {
    const read = await Promise.all(views.map((v) => wakeOf(deps, me.id, signed, params, v)));
    views.forEach((v, i) => { if (!read[i]) skipped.push({ id: v.id, error: "bad_agent" }); });
    views = read.filter((v): v is View => v !== null);
    if (!views.length) return { status: statusOfError("not_member"), body: { error: "not_member" } };
  }
  const split = splitViews(await withNodeTips(deps.rpc, me.id, data.room, views, params));
  const messages = await withRoomAttachments({ rpc: deps.rpc }, data.room, split.messages);
  if (!messages) return { status: 500, body: { error: "internal" } };
  return {
    status: 200,
    body: await withTexts(deps.rpc, {
      kind: data.kind, room: data.room, last_seq: data.last_seq, full: data.full,
      messages, views: split.views,
      ...(skipped.length ? { skipped } : {}),
    }, params.tip_texts),
  };
}
