import type { Rpc } from "./attachments.ts";
import { rpcMissing } from "./account_me.ts";
import { listLaunchers } from "./launch.ts";
import { readMembers } from "./member_list.ts";
import { handleResume, parseResumeCursor, RESUME_CURSOR_VERSION, type ResumeDeps } from "./resume.ts";
import type { SigState } from "./owner_sign.ts";
import { acceptedRosterAgents, normalizeRosterAgents } from "./roster.ts";
import { handleNodeRoomAction, type Reply } from "./rooms.ts";
import { sha256Hex } from "./signal.ts";

export const MARK_KINDS = ["roster", "rooms", "launchers", "device_prefs", "chat_pins", "projects", "accounts"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];
export const MARK_MAX = 64;
export const ROSTER_NAMES_MAX = 100;

const TICKING = new Set(["last_seen_at", "last_active_at", "updated_at", "launcher_at", "age_s"]);
const ROOM_MESSAGE = new Set([...TICKING, "last_seq", "last_at", "last_from", "last_from_name", "last_from_kind", "last_body", "unread"]);

const ACCOUNT_REPORTED = new Set([...TICKING, "reported_at"]);
const ACCOUNT_SEEN = new Set([...ACCOUNT_REPORTED, "seen_at", "seen_node"]);

type Row = Record<string, unknown>;
type Content = { is: "content"; value: unknown } | { is: "denied" } | { is: "failed" };
export type MarkDeps = ResumeDeps & { signState: SigState; web: boolean; report: (body: unknown) => Promise<Reply> };
export type MarkCaller = { id: string; tenant_id: string | null };

const isRecord = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseMarks(raw: unknown): Partial<Record<MarkKind, string>> | "bad" {
  if (!isRecord(raw)) return "bad";
  const out: Partial<Record<MarkKind, string>> = {};
  for (const kind of MARK_KINDS) {
    const v = raw[kind];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string" || v.length > MARK_MAX) return "bad";
    out[kind] = v;
  }
  return out;
}

function steady(v: unknown, skip: ReadonlySet<string>): unknown {
  if (Array.isArray(v)) return v.map((x) => steady(x, skip));
  if (!isRecord(v)) return v;
  return Object.fromEntries(Object.keys(v).filter((k) => !skip.has(k)).sort().map((k) => [k, steady(v[k], skip)]));
}

const byId = (a: unknown, b: unknown): number => {
  const [x, y] = [a, b].map((r) => String((r as Row | null)?.id ?? ""));
  return x < y ? -1 : x > y ? 1 : 0;
};

export async function markOf(value: unknown): Promise<string> {
  return (await sha256Hex(JSON.stringify(steady(value, TICKING)) ?? "null")).slice(0, 32);
}

export function roomsWithoutNews(list: unknown, caughtUp: readonly string[]): Content {
  if (!isRecord(list) || !Array.isArray(list.rooms)) return failed("rooms", "bad_shape");
  const rooms = [...list.rooms].sort(byId).map((r) => caughtUp.includes(String((r as Row | null)?.id)) ? steady(r, ROOM_MESSAGE) : r);
  return { is: "content", value: { ...list, rooms } };
}

const failed = (what: string, why: unknown): Content => {
  console.error("resume marks", what, why);
  return { is: "failed" };
};

async function readPref(user: string | null, key: string, ask: (user: string) => ReturnType<Rpc>): Promise<Content> {
  if (!user) return { is: "denied" };
  const { data, error } = await ask(user);
  if (error || !isRecord(data)) return failed(key, error ?? "bad_shape");
  const refused = data.error;
  if (refused === "not_found") return { is: "denied" };
  return refused ? failed(key, refused) : { is: "content", value: data[key] ?? null };
}

async function readRoster(deps: MarkDeps, me: MarkCaller): Promise<Content> {
  const r = await readMembers(deps.rpc, me, deps.web);
  const why = r.error ?? r.statusError ?? (Array.isArray(r.members) ? null : "bad_shape");
  return why ? failed("roster", why) : { is: "content", value: r.members };
}

async function readLaunchers(deps: MarkDeps, me: MarkCaller): Promise<Content> {
  const r = await listLaunchers({ rpc: deps.rpc, ring: deps.room.ring }, me.id, undefined, deps.signed);
  if (r.status === 200) return isRecord(r.body) ? { is: "content", value: r.body } : failed("launchers", "bad_shape");
  return r.status === 403 ? { is: "denied" } : failed("launchers", r.body.error);
}

const hasReading = (a: unknown): boolean => isRecord(a) && Array.isArray(a.windows) && a.windows.length > 0;

async function readAccounts(deps: MarkDeps, me: MarkCaller): Promise<Content> {
  if (deps.web || !deps.signed) return { is: "denied" };
  const { data, error } = await deps.rpc("asn_relay_acct_roster", { p_actor: me.id, p_signed_user: deps.signed });
  if (error || !isRecord(data)) return failed("accounts", error ?? "bad_shape");
  if (data.error === "forbidden") return { is: "denied" };
  return Array.isArray(data.accounts) ? { is: "content", value: data.accounts.map((a: unknown) => steady(a, hasReading(a) ? ACCOUNT_SEEN : ACCOUNT_REPORTED)) } : failed("accounts", data.error ?? "bad_shape");
}

async function guarded(what: string, read: () => Promise<Content>): Promise<Content> {
  try {
    return await read();
  } catch (e) {
    return failed(what, String(e));
  }
}

const WAITING = ["launch", "partner_op", "acct_switch", "secret_req", "term_req", "view_req", "perm_req"] as const;
const SIGNED_ONLY: readonly string[] = ["secret_req", "perm_req"];

type Waiting = { pending: Record<string, boolean> | null; unsure: string[] };

async function readWaiting(deps: MarkDeps, me: MarkCaller): Promise<Waiting> {
  const none: Waiting = { pending: null, unsure: ["pending"] };
  try {
    const { data, error } = await deps.rpc("asn_relay_resume_waiting", { p_node: me.id, p_signed_user: deps.signed });
    if (error && rpcMissing(error)) {
      console.warn("resume waiting: 資料庫還沒有這支函式，請用戶端照舊各自問", me.id);
      return none;
    }
    if (error || !isRecord(data) || WAITING.some((k) => typeof data[k] !== "boolean")) {
      console.error("resume waiting", me.id, error ?? "bad_shape");
      return none;
    }
    const unproven = deps.signState === "invalid";
    const unsure = unproven ? ["secret_req", "term_req", "perm_req"].filter((k) => data[k] !== true && !(deps.web && SIGNED_ONLY.includes(k))) : [];
    const asked = WAITING.filter((k) => !unsure.includes(k) && (!SIGNED_ONLY.includes(k) || (!deps.web && deps.signed)));
    return { pending: Object.fromEntries(asked.map((k) => [k, data[k] as boolean])), unsure };
  } catch (e) {
    console.error("resume waiting", me.id, String(e));
    return none;
  }
}

async function keepRoster(deps: MarkDeps, me: MarkCaller, names: string[]): Promise<boolean> {
  const kept = acceptedRosterAgents(normalizeRosterAgents(names.map((name) => ({ name })), me.id)).map((a) => a.name);
  try {
    const { data, error } = await deps.rpc("asn_relay_roster_keep", { p_node: me.id, p_names: kept });
    if (error) {
      if (rpcMissing(error)) console.warn("resume roster: 資料庫還沒有這支函式，請用戶端整份回報", me.id);
      else console.error("resume roster", me.id, error);
      return false;
    }
    const refused = (data as Row | null)?.error;
    if (refused) console.error("resume roster refused", me.id, refused);
    return (data as Row | null)?.kept === true;
  } catch (e) {
    console.error("resume roster", me.id, String(e));
    return false;
  }
}

async function reportPresence(deps: MarkDeps, me: MarkCaller, body: unknown): Promise<Row> {
  try {
    const r = await deps.report(body);
    return r.status === 200 ? r.body : { ...r.body, status: r.status };
  } catch (e) {
    console.error("resume presence", me.id, String(e));
    return { error: "internal", status: 500 };
  }
}

const namesOf = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length <= ROSTER_NAMES_MAX && v.every((n) => typeof n === "string") ? v as string[] : null;

async function onlyRoomList(deps: MarkDeps, me: MarkCaller, params: Row): Promise<Reply> {
  const cursor = parseResumeCursor(params.cursor);
  if (!cursor) return { status: 400, body: { error: "bad_cursor" } };
  const agent = typeof params.as_agent === "string" && params.as_agent ? params.as_agent : null;
  const list = await handleNodeRoomAction(deps.room, me, "room_list", agent ? { as_agent: agent } : {});
  if (list.status === 200) deps.onRooms?.(list.body, []);
  else console.error("resume marks", "rooms", list.status, list.body.error);
  return { status: 200, body: { v: RESUME_CURSOR_VERSION, mail: [], rooms: [], cursor, has_more: false } };
}

const flagOf = (v: unknown): boolean | null => v === undefined || v === null || v === false ? false : v === true ? true : null;

export async function handleResumeMarks(deps: MarkDeps, me: MarkCaller, params: Row): Promise<Reply> {
  if (params.marks === undefined || params.marks === null) return await handleResume(deps, me, params);
  const had = parseMarks(params.marks);
  const names = (params.roster_names ?? undefined) === undefined ? undefined : namesOf(params.roster_names);
  const only = flagOf(params.only_marks);
  if (had === "bad" || names === null || only === null) return { status: 400, body: { error: "bad_marks" } };

  let rooms: Content = { is: "failed" };
  const base = await (only ? onlyRoomList : handleResume)({ ...deps, onRooms: (list, caughtUp) => { rooms = roomsWithoutNews(list, caughtUp); } }, me, params);
  if (base.status !== 200) return base;

  const presence = (params.presence ?? undefined) === undefined ? undefined : await reportPresence(deps, me, params.presence);
  const rosterKept = names === undefined ? undefined : await keepRoster(deps, me, names);

  const readers: Record<MarkKind, () => Promise<Content>> = {
    roster: () => readRoster(deps, me),
    rooms: () => Promise.resolve(deps.signState === "invalid" ? { is: "denied" } : rooms),
    launchers: () => readLaunchers(deps, me),
    device_prefs: () => readPref(deps.signed, "prefs", (user) => deps.rpc("asn_account_device_prefs", { p_user: user, p_prefs: null })),
    chat_pins: () => readPref(deps.signed, "pins", (user) => deps.rpc("asn_account_chat_pins", { p_user: user, p_pins: null })),
    projects: () => readPref(deps.signed, "projects", (user) => deps.rpc("asn_account_projects", { p_user: user, p_projects: null, p_have: null })),
    accounts: () => readAccounts(deps, me),
  };
  const [waiting, ...contents] = await Promise.all([readWaiting(deps, me), ...MARK_KINDS.map((k) => guarded(k, readers[k]))]);

  const changed: Record<string, string> = {};
  const known: MarkKind[] = [];
  const unsure: string[] = [];
  for (const [i, kind] of MARK_KINDS.entries()) {
    const c = contents[i];
    if (c.is === "failed" || (c.is === "denied" && deps.signState === "invalid" && !(deps.web && kind === "accounts"))) unsure.push(kind);
    if (c.is !== "content") continue;
    known.push(kind);
    const mark = await markOf(c.value);
    if (mark !== had[kind]) changed[kind] = mark;
  }
  unsure.push(...waiting.unsure);
  return {
    status: 200,
    body: {
      ...base.body,
      changed,
      known,
      ...(waiting.pending ? { pending: waiting.pending } : {}),
      ...(unsure.length ? { unsure } : {}),
      ...(presence === undefined ? {} : { presence }),
      ...(rosterKept === undefined ? {} : { roster_kept: rosterKept }),
    },
  };
}
