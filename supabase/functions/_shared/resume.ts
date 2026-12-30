import { readNodeInbox } from "./inbox_exclude.ts";
import { handleNodeRoomAction, type Reply, ROOM_ID_RE, type RoomDeps, WINDOW_SEP } from "./rooms.ts";
import { type Rpc, withAttachments, withRoomAttachments } from "./attachments.ts";
import { UUID_RE } from "./id_format.ts";
import { withMailTips, withRoomTips } from "./mail_tips.ts";

export const RESUME_ACTION = "resume";
export const RESUME_CURSOR_VERSION = 1;
export const RESUME_MAIL_LIMIT = 50;
export const RESUME_ROOM_LIMIT = 50;
export const RESUME_ROOMS_PER_CALL = 10;
export const RESUME_CURSOR_ROOMS_MAX = 500;

const AT_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;

export type MailCursor = { at: string; id: string };
export type ResumeCursor = { v: typeof RESUME_CURSOR_VERSION; mail: MailCursor | null; rooms: Record<string, number> };

export type ResumeDeps = {
  rpc: Rpc;
  room: RoomDeps;
  signed: string | null;
  onRooms?: (list: unknown, caughtUp: string[]) => void;
};

type RoomRow = { id?: unknown; last_seq?: unknown; mine?: { member?: unknown }[] };
type Row = Record<string, unknown>;

const isRecord = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const seqOf = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

function mailCursorOf(v: unknown): MailCursor | null | undefined {
  if (v === undefined || v === null) return null;
  if (!isRecord(v) || typeof v.at !== "string" || typeof v.id !== "string") return undefined;
  return AT_RE.test(v.at) && UUID_RE.test(v.id) ? { at: v.at, id: v.id } : undefined;
}

function roomCursorOf(v: unknown): Record<string, number> | undefined {
  if (v === undefined || v === null) return {};
  if (!isRecord(v)) return undefined;
  const entries = Object.entries(v);
  if (entries.length > RESUME_CURSOR_ROOMS_MAX) return undefined;
  const out: Record<string, number> = {};
  for (const [room, seq] of entries) {
    const n = seqOf(seq);
    if (!ROOM_ID_RE.test(room) || n === null) return undefined;
    out[room] = n;
  }
  return out;
}

export function parseResumeCursor(raw: unknown): ResumeCursor | null {
  if (raw === undefined || raw === null) return { v: RESUME_CURSOR_VERSION, mail: null, rooms: {} };
  if (!isRecord(raw) || raw.v !== RESUME_CURSOR_VERSION) return null;
  const mail = mailCursorOf(raw.mail);
  const rooms = roomCursorOf(raw.rooms);
  if (mail === undefined || rooms === undefined) return null;
  return { v: RESUME_CURSOR_VERSION, mail, rooms };
}

export const callerKeys = (node: string, agent: string | null, signed: string | null): string[] =>
  agent ? [`${node}${WINDOW_SEP}${agent}`] : [...(signed ? [`~u:${signed}`] : []), node];

function lastMailCursor(mail: unknown[], prev: MailCursor | null): MailCursor | null {
  const last = mail.at(-1);
  if (!isRecord(last)) return prev;
  return mailCursorOf({ at: last.created_at, id: last.id }) ?? prev;
}

export async function handleResume(deps: ResumeDeps, me: { id: string }, params: Row): Promise<Reply> {
  const cursor = parseResumeCursor(params.cursor);
  if (!cursor) return { status: 400, body: { error: "bad_cursor" } };
  const agent = typeof params.as_agent === "string" && params.as_agent ? params.as_agent : null;
  const list = await handleNodeRoomAction(deps.room, me, "room_list", agent ? { as_agent: agent } : {});
  if (list.status !== 200) return list;

  const exclude = typeof params.exclude === "string" ? params.exclude : null;
  const inbox = await readNodeInbox(deps.rpc, me.id, exclude, { after: cursor.mail, limit: RESUME_MAIL_LIMIT });
  if (inbox.error) {
    console.error("resume inbox", inbox.error);
    return { status: 500, body: { error: "internal" } };
  }
  const mail = Array.isArray(inbox.data) ? inbox.data : [];

  const keys = callerKeys(me.id, agent, deps.signed);
  const rows: RoomRow[] = Array.isArray(list.body?.rooms) ? list.body.rooms : [];
  const mine = rows.filter((r): r is RoomRow & { id: string } =>
    typeof r.id === "string" && ROOM_ID_RE.test(r.id) && (r.mine ?? []).some((m) => typeof m.member === "string" && keys.includes(m.member))
  );
  deps.onRooms?.(list.body, mine.map((r) => r.id));
  const behind = mine.filter((r) => (seqOf(r.last_seq) ?? 0) > (cursor.rooms[r.id] ?? 0)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const batch = behind.slice(0, RESUME_ROOMS_PER_CALL);
  let more = mail.length >= RESUME_MAIL_LIMIT || behind.length > batch.length;

  const nextRooms: Record<string, number> = {};
  for (const r of mine) if (r.id in cursor.rooms) nextRooms[r.id] = cursor.rooms[r.id];
  const rooms: Row[] = [];
  for (const r of batch) {
    const since = cursor.rooms[r.id] ?? 0;
    const read = await handleNodeRoomAction(deps.room, me, "room_read", { room: r.id, since, limit: RESUME_ROOM_LIMIT, ...(agent ? { as_agent: agent } : {}) });
    if (read.status !== 200) return read;
    const messages: Row[] | null = await withRoomAttachments({ rpc: deps.rpc }, r.id, read.body.messages ?? []);
    if (!messages) return { status: 500, body: { error: "internal" } };
    const seqs = messages.map((m) => seqOf(m.seq)).filter((s): s is number => s !== null);
    const full = seqs.length >= RESUME_ROOM_LIMIT;
    const top = Math.max(since, ...seqs);
    nextRooms[r.id] = full ? top : Math.max(top, seqOf(read.body.last_seq) ?? 0);
    if (full) more = true;
    rooms.push(await withRoomTips(deps.rpc, me.id, { room: r.id, ...read.body, messages }, { tips: params.tips, room: r.id, as_agent: agent }));
  }

  const messages = await withAttachments({ rpc: deps.rpc }, mail);
  if (!messages) return { status: 500, body: { error: "internal" } };
  const { messages: mailOut, ...texts } = await withMailTips(deps.rpc, me.id, { messages }, { tips: params.tips, tip_texts: params.tip_texts });
  return {
    status: 200,
    body: {
      v: RESUME_CURSOR_VERSION,
      ...texts,
      mail: mailOut,
      rooms,
      cursor: { v: RESUME_CURSOR_VERSION, mail: lastMailCursor(mail, cursor.mail), rooms: nextRooms },
      has_more: more,
    },
  };
}
