// 群組（rooms）共用邏輯：節點（AI）用的 relay 函式與帳號擁有者登入用的路徑共用，規劃見 docs/relay/GROUPS.md（早期設計）。
// 資料與權限的最後一道關在資料庫函式 asn_relay_room_*（見 supabase/migrations/）；這裡負責：解析 @點名、判定誰該回、節點動作的分派與拒絕。

// deno-lint-ignore no-explicit-any
type Json = any;
import { rpcMissing } from "./account_me.ts";
import { noteHeld, type RankInput, type RoomRank } from "./wake_rank.ts";
import { isReservedSender } from "./reserved_sender.ts";
import { PARTNER_ID_RE, PARTNER_NAME_MAX } from "./partner_name.ts";
import { ROOM_ID_RE, UUID_RE } from "./id_format.ts";
import { parseClientId } from "./send_client_id.ts";
import { storableText } from "./storable_text.ts";
import { ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT, withCardDefaults, withPaidAsk } from "./card_quota.ts";
import type { LinkRef } from "./link_push.ts";
import { NOT_ONE_LINE } from "./groups.ts";
import { visibleName } from "./visible_name.ts";

export const OWNER_KEY = "~owner";
export const WINDOW_SEP = "~";
export const MAX_MENTIONS = 8;
export const BODY_MAX = 20000;
export { ROOM_ID_RE };

export const OWNER_ONLY_ACTIONS = new Set(["room_create", "room_add", "room_remove", "room_pin_set"]);

export const CONFIRM_KINDS = ["data_change", "deploy", "spend", "external_send", "account_config", "install_software", "other"] as const;

export type RoomMember = { key: string; name: string; role?: string; kind?: string; node_role?: string; label?: string; display_label?: string; member_kind?: string; online?: boolean;
  partner_id?: string };
export type RoomMessage = {
  seq: number; from: string; from_name?: string; trust: string; body: string; mentions: string[]; at: string;
  from_kind?: string; relation?: string; from_label?: string; from_display_label?: string; from_owner_name?: string | null; is_seed?: boolean; wake_ok?: boolean;
  read_count?: number; read_total?: number; read_by?: string[]; unread_by?: string[];
  wake_info?: { key: string; label: string; rank: number; hold: boolean; fb?: boolean; limited?: boolean }[] | null;
};

export const keyOf = (node: string, agent?: string | null) => (agent ? `${node}${WINDOW_SEP}${agent}` : node);

const MENTION_END = /[\s\p{P}\p{S}]/u;
const QUOTE_LINE = /^((?:〔(?:照片|檔案)〕[^\n]*\n)*)↩ 回覆 [^：\n]+：[^\n]*(?:\n|$)/u;
const LINK_BEFORE = /(?:https?:\/\/|www\.)[^\s<>")\]\u3000-\u303f\uff00-\uffef]*$/;
const insideAddress = (s: string, at: number, end: number) =>
  LINK_BEFORE.test(s.slice(Math.max(0, at - 300), at)) || (/[a-z0-9._%+-]/.test(s.slice(Math.max(0, at - 1), at)) && /^\.[a-z]/.test(s.slice(end, end + 2)));
const charAt = (s: string, i: number) => (i < s.length ? String.fromCodePoint(s.codePointAt(i)!) : "");
export const withoutQuote = (body: string) => body.replace(QUOTE_LINE, "$1");

const mentionText = (name: string) => name.replaceAll("＠", "@").toLowerCase();
const OTHER_NUMBER = /^(?:（\d{1,2}）|#\d{1,2}（)/;
type MentionHit = { key: string; at: number; end: number; address: boolean };
function mentionHits(body: string, members: RoomMember[]): MentionHit[] {
  const cands: { text: string; key: string }[] = [];
  const sameName = new Map<string, Set<string>>();
  const seen = (name?: string) => mentionText(visibleName(name));
  for (const m of members) for (const n of [seen(m.name), seen(m.label)]) if (n) sameName.set(n, (sameName.get(n) ?? new Set()).add(m.key));
  const alone = (name?: string) => (sameName.get(seen(name))?.size ?? 0) < 2;
  for (const m of members) {
    const names = new Set([m.key]);
    if (m.name && alone(m.name)) names.add(m.name);
    if (m.label && alone(m.label)) names.add(m.label);
    if (m.display_label) names.add(m.display_label);
    if (m.key === OWNER_KEY) names.add("主人");
    for (const n of [...names]) names.add(visibleName(n));
    for (const n of names) if (n) cands.push({ text: mentionText(n), key: m.key });
  }
  cands.sort((a, b) => b.text.length - a.text.length);
  const lower = body.replaceAll("＠", "@").toLowerCase();
  const hits: MentionHit[] = [];
  for (let i = lower.indexOf("@"); i >= 0; i = lower.indexOf("@", i)) {
    const hit = cands.find((c) => {
      const next = lower.startsWith(c.text, i + 1) ? charAt(lower, i + 1 + c.text.length) : null;
      return next === "" || (next !== null && MENTION_END.test(next) && next !== "-" && next !== "_" && !OTHER_NUMBER.test(lower.slice(i + 1 + c.text.length, i + 6 + c.text.length)));
    });
    const end = i + 1 + (hit?.text.length ?? 0);
    if (hit) hits.push({ key: hit.key, at: i, end, address: insideAddress(lower, i, end) });
    i = end;
  }
  return hits;
}
export const parseMentions = (body: string, members: RoomMember[], max = MAX_MENTIONS): string[] =>
  [...new Set(mentionHits(body, members).filter((h) => !h.address).map((h) => h.key))].slice(0, max);

const NOT_MENTION_START = /[A-Za-z0-9._%+\-/@]/;
const MENTION_TAIL_PUNCT = /[，。、；：！？,.;:!?]+$/u;
export function unmatchedMentions(body: string, members: RoomMember[], max = MAX_MENTIONS): string[] {
  const out: string[] = [];
  const text = body.replaceAll("＠", "@");
  const hits = mentionHits(body, members);
  for (let i = text.indexOf("@"); i >= 0; i = text.indexOf("@", i + 1)) {
    if (hits.some((h) => h.at <= i && i < h.end)) continue;
    if (i > 0 && NOT_MENTION_START.test(text[i - 1])) continue;
    const rest = text.slice(i + 1);
    let end = rest.search(/[\s，。、；：！？,;!?]/u);
    if (end < 0) end = rest.length;
    const name = rest.slice(0, Math.min(end, PARTNER_NAME_MAX)).replace(MENTION_TAIL_PUNCT, "");
    if (!name) continue;
    if (!out.includes(name)) out.push(name);
    if (out.length >= max) break;
  }
  return out;
}

// 這則訊息該不該由 selfKey 這位成員回：有點名時只有被點名的回（owner 發的也一樣，點了誰就只有誰回）；
// 沒點名時，trust=owner（帳號擁有者本人）發的大家都可回；自己發的不回
// 第 1a 期補充：升級時複製的開頭紀錄（is_seed）與系統訊息一律不叫醒；被點名但超過額度或主人關掉「接受別人點名」（wake_ok=false）也不叫醒，只記未讀
export function shouldRespond(
  msg: { from: string; trust: string; mentions?: string[]; is_seed?: boolean; from_kind?: string; wake_ok?: boolean },
  selfKey: string,
): boolean {
  if (msg.from === selfKey) return false;
  if (msg.is_seed || msg.from_kind === "system") return false;
  const mentions = msg.mentions ?? [];
  if (mentions.length) return mentions.includes(selfKey) && msg.wake_ok !== false;
  return msg.trust === "owner";
}

export type Wake = { rank: number; total: number; before: string[]; score?: number; hold?: true; fb?: true };
const isAiMember = (m: RoomMember) => !m.key.startsWith("~") && m.kind !== "owner" && m.kind !== "human" && m.member_kind !== "human";
const isOnline = (m: RoomMember) => m.online !== false;
const wakeSortKey = (m: RoomMember) => m.label || m.name || m.key;
type WakeMsg = { from: string; trust: string; mentions?: string[]; is_seed?: boolean; from_kind?: string; wake_ok?: boolean };
const labelCmp = (a: RoomMember, b: RoomMember) => {
  const x = wakeSortKey(a), y = wakeSortKey(b);
  return x < y ? -1 : x > y ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
};
export function wokenAis(msg: WakeMsg, members: RoomMember[], selfKey: string): RoomMember[] | null {
  if (msg.from === selfKey) return null;
  if (!shouldRespond(msg, selfKey)) return null;
  const woken = members.filter((m) => (m.key === selfKey || (isAiMember(m) && isOnline(m) && shouldRespond({ ...msg, wake_ok: true }, m.key))));
  const uniq = [...new Map(woken.map((m) => [m.key, m])).values()];
  uniq.sort(labelCmp);
  return uniq.some((m) => m.key === selfKey) ? uniq : null;
}
export function wokenOffline(msg: WakeMsg, members: RoomMember[], selfKey: string): RoomMember[] {
  const off = members.filter((m) => m.key !== selfKey && isAiMember(m) && !isOnline(m) && shouldRespond({ ...msg, wake_ok: true }, m.key));
  return [...new Map(off.map((m) => [m.key, m])).values()].sort(labelCmp);
}
export type WakeScores = { scores: Record<string, number>; min: number; exemptMentioned?: boolean };
function splitWoken(uniq: RoomMember[], msg: WakeMsg, rank?: WakeScores, members: RoomMember[] = []): { passers: RoomMember[]; held: RoomMember[]; sc: (m: RoomMember) => number | undefined; fb: RoomMember | null } {
  if (!rank) return { passers: uniq, held: [], sc: () => undefined, fb: null };
  const sc = (m: RoomMember) => rank.scores[wakeSortKey(m)];
  const exempt = (m: RoomMember) => !!rank.exemptMentioned && (msg.mentions ?? []).includes(m.key);
  const passes = (m: RoomMember) => sc(m) === undefined || sc(m)! >= rank.min || exempt(m);
  const passers = uniq.filter(passes);
  // 分數高的在前；同分用固定規則穩定排序
  passers.sort((a, b) => (sc(b) ?? 0) - (sc(a) ?? 0) || labelCmp(a, b));
  let held = uniq.filter((m) => !passes(m));
  // 保底（#230）：真人（含 owner）發的訊息，被叫醒的人全部低於門檻時，分數最高的一位通過，免得沒人理使用者；
  // AI 發的訊息全低分維持全部略過（避免 AI 互相叫來叫去）。同分用固定規則穩定決勝
  let fb: RoomMember | null = null;
  if (!passers.length && held.length && senderIsHuman(msg, members)) {
    held = [...held].sort((a, b) => (sc(b) ?? 0) - (sc(a) ?? 0) || labelCmp(a, b));
    fb = held[0];
    passers.push(fb);
    held = held.slice(1);
  }
  return { passers, held, sc, fb };
}
// 發訊者是不是真人：先看成員名單（不是 AI 就是真人）；名單查不到（跨租戶）時只認 trust=owner；其餘保守當作 AI
function senderIsHuman(msg: WakeMsg, members: RoomMember[]): boolean {
  const s = members.find((m) => m.key === msg.from);
  if (s) return !isAiMember(s);
  return msg.from.startsWith("~") || (msg.trust === "owner" && msg.from_kind !== "ai");
}
export function wakeOrder(msg: WakeMsg, members: RoomMember[], selfKey: string, rank?: WakeScores): Wake | null {
  const uniq = wokenAis(msg, members, selfKey);
  if (!uniq) return null;
  const { passers, held, sc, fb } = splitWoken(uniq, msg, rank, members);
  const me = uniq.find((m) => m.key === selfKey)!;
  const score = sc(me);
  if (held.includes(me)) return { rank: 0, total: passers.length, before: [], score, hold: true };
  const i = passers.findIndex((m) => m.key === selfKey);
  return { rank: i + 1, total: passers.length, before: passers.slice(0, i).map(wakeSortKey), ...(score === undefined ? {} : { score }), ...(fb === me ? { fb: true as const } : {}) };
}

/** 存在訊息上的叫醒結果（#231）：key 是讀者視角的成員鍵（後台還原成真實鍵）；rank 從 1 起，被略過的 rank 為 0。只存順序與是否略過，不存內文 */
export type WakeInfoEntry = { key: string; rank: number; hold: boolean; score?: number; fb?: true; lim?: true };
export function wakeInfoOf(msg: WakeMsg, members: RoomMember[], selfKey: string, rank?: WakeScores): WakeInfoEntry[] | null {
  const uniq = wokenAis(msg, members, selfKey);
  if (!uniq) return null;
  const { passers, held, sc, fb } = splitWoken(uniq, msg, rank, members);
  const ent = (m: RoomMember, r: number, hold: boolean): WakeInfoEntry => ({ key: m.key, rank: r, hold, ...(sc(m) === undefined ? {} : { score: Math.round(sc(m)! * 100) / 100 }), ...(fb === m ? { fb: true as const } : {}) });
  // 離線的人也列出來（標略過、排最後；畫面依成員當下的在線狀態標「離線」），他們上線讀到這則時照樣會依當時的名單被叫醒
  const offline = wokenOffline(msg, members, selfKey).filter((m) => !held.includes(m));
  return [...passers.map((m, i) => ent(m, i + 1, false)), ...held.sort(labelCmp).map((m) => ent(m, 0, true)), ...offline.map((m) => ({ key: m.key, rank: 0, hold: true }))];
}

type StoredWake = { key: string; label?: string; rank: number; hold: boolean }[];
export function isSilentAiMsg(msg: { from: string; body?: string; mentions?: string[]; is_seed?: boolean; from_kind?: string }, members: RoomMember[]): boolean {
  if ((msg.mentions ?? []).length || msg.is_seed || msg.from_kind === "system" || msg.from_kind === "human") return false;
  if (typeof msg.body === "string" && unmatchedMentions(withoutQuote(msg.body), members, 1).length) return false;
  if (msg.from_kind === "ai") return true;
  const s = members.find((m) => m.key === msg.from);
  return !!s && isAiMember(s);
}
/** 候選：發言者以外、讀者看得到的 AI 成員（真人不列），依固定規則排序 */
export function silentCandidates(msg: { from: string }, members: RoomMember[]): RoomMember[] {
  const c = members.filter((m) => isAiMember(m) && isOnline(m) && m.key !== msg.from);
  return [...new Map(c.map((m) => [m.key, m])).values()].sort(labelCmp);
}
/** 分數 → 要存的 wake_info：≥ 門檻者依分數高到低（同分固定規則）排順位，其餘略過；沒有保底 */
export function silentWakeInfo(cands: RoomMember[], scores: Record<string, number>, min: number): WakeInfoEntry[] {
  const sc = (m: RoomMember) => scores[wakeSortKey(m)];
  const pass = cands.filter((m) => sc(m) >= min).sort((a, b) => sc(b) - sc(a) || labelCmp(a, b));
  const held = cands.filter((m) => !(sc(m) >= min));
  const ent = (m: RoomMember, rank: number, hold: boolean): WakeInfoEntry => ({ key: m.key, rank, hold, score: Math.round(sc(m) * 100) / 100 });
  return [...pass.map((m, i) => ent(m, i + 1, false)), ...held.map((m) => ent(m, 0, true))];
}
/** 從存下的 wake_info（讀者視角）算這位讀者的 for_me 與順位；不在名單或被略過＝不叫醒（略過者 for_me 必為 false，舊橋才不會立刻回） */
export function wakeFromStored(info: StoredWake, selfKey: string): { for_me: boolean; wake?: Wake } {
  const on = info.filter((e) => e && !e.hold && Number.isInteger(e.rank) && e.rank >= 1).sort((a, b) => a.rank - b.rank);
  const i = on.findIndex((e) => e.key === selfKey);
  if (i < 0) return { for_me: false };
  return { for_me: true, wake: { rank: i + 1, total: on.length, before: on.slice(0, i).map((e) => e.label || e.key) } };
}

export type RoomDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>, ref?: LinkRef) => Promise<void>;
  rosterHas: (node: string, agent: string) => Promise<boolean | null>;
  beforeRing?: (seq: number) => Promise<void>;
  afterPost?: (room: string, seq: number | null) => void;
  onSeen?: (room: string, seq: number) => void;
  rank?: RoomRank | null;
  clientId?: string | null;
};
export type Reply = { status: number; body: Json; duplicate?: true };

const err = (status: number, error: string, extra: Json = {}): Reply => ({ status, body: { error, ...extra } });
export const num = (v: unknown): number | null => (typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

export function replySeq(v: unknown): number | null {
  const n = typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : typeof v === "number" ? v : null;
  return n !== null && Number.isInteger(n) && n > 0 ? n : null;
}

// SQL 函式回 {error: …} 時對應的 HTTP 狀態
export function statusOfError(e: string): number {
  switch (e) {
    case "rate_limited": return 429;
    case "forbidden": case "not_member": case "unknown_agent": case "view_only": return 403;
    case "not_found": return 404;
    case "id_taken": case "version_conflict": case "no_host": case "card_empty": case "already_requested": case "no_owner": case "owner_not_member": return 409;
    default: return 400;
  }
}

async function call(deps: RoomDeps, fn: string, args: Record<string, unknown>): Promise<{ data: Json } | Reply> {
  return settle(fn, await deps.rpc(fn, args));
}
function settle(fn: string, { data, error }: { data: Json; error: unknown }): { data: Json } | Reply {
  if (error) { console.error(fn, error); return err(500, "internal"); }
  if (data?.error) return err(statusOfError(data.error), data.error, data.version !== undefined ? { version: data.version } : {});
  return { data };
}
const isReply = (r: { data: Json } | Reply): r is Reply => "status" in r;

const shownNames = (members: RoomMember[], pick: (key: string) => boolean) =>
  members.filter((m) => pick(m.key)).map((m) => m.display_label || m.label || m.name);

type Actor = { node: string; agent?: string | null; owner?: boolean };
const actorArgs = (who: Actor, room: string) => ({ p_node: who.node, p_agent: who.agent ?? null, p_room: room, p_owner: Boolean(who.owner) });
type Posted = { from?: unknown; suppressed?: unknown };
async function outOfCards(rpc: RoomDeps["rpc"], room: string, posted: Posted, membersOf: () => RoomMember[] | Promise<RoomMember[]>): Promise<{ out_of_cards?: string[] }> {
  const missed = Array.isArray(posted.suppressed) ? posted.suppressed : [];
  if (!missed.length || typeof posted.from !== "string" || !posted.from.startsWith("~u:")) return {};
  const { data, error } = await rpc("asn_relay_room_out_of_cards", { p_room: room, p_members: missed });
  if (error) {
    if (!rpcMissing(error)) console.error("out of cards lookup failed", error);
    return {};
  }
  const refs = new Set(Array.isArray(data?.refs) ? data.refs : []);
  if (!refs.size) return {};
  const labels = shownNames(await membersOf(), (key) => refs.has(key));
  return labels.length ? { out_of_cards: labels } : {};
}

const replayOf = async (rpc: RoomDeps["rpc"], room: string, d: Json, membersOf: () => RoomMember[] | Promise<RoomMember[]>): Promise<Reply> =>
  ({ status: 200, body: { seq: d.seq, ...d.reply, ...await outOfCards(rpc, room, d, membersOf) }, duplicate: true });

export async function findRoomPost(rpc: RoomDeps["rpc"], node: string, room: string, clientId: string | null): Promise<Reply | null> {
  if (!clientId) return null;
  const { data, error } = await rpc("asn_relay_room_post_lookup", { p_node: node, p_room: room, p_client_id: clientId });
  if (error && !rpcMissing(error)) console.error("asn_relay_room_post_lookup", error);
  if (typeof data?.seq !== "number") return null;
  return await replayOf(rpc, room, data, async () => {
    const mem = await rpc("asn_relay_room_members", actorArgs({ node }, room));
    return Array.isArray(mem.data?.members) ? mem.data.members : [];
  });
}

async function repliedMember(deps: RoomDeps, who3: ReturnType<typeof actorArgs>, seq: number): Promise<string | null> {
  const { data, error } = await deps.rpc("asn_relay_room_read", { ...who3, p_since: seq - 1, p_limit: 1, p_tail: false, p_mark: false });
  if (error || data?.error) console.error("reply target lookup failed", error ?? data.error);
  const m = data?.messages?.[0];
  return m?.seq === seq && m.from_kind !== "system" && m.from !== data.key ? m.from : null;
}

export async function postMessage(
  deps: RoomDeps, who: Actor, room: string, body: string, replyTo: number | null = null,
): Promise<Reply> {
  const who3 = actorArgs(who, room);
  const mem = await call(deps, "asn_relay_room_members", who3);
  if (isReply(mem)) return mem;
  const said = withoutQuote(body);
  const named = parseMentions(said, mem.data.members ?? [], Infinity);
  const repliedKey = replyTo && named.length >= MAX_MENTIONS ? await repliedMember(deps, who3, replyTo) : null;
  const wanted = (mem.data.members ?? []).some((m: RoomMember) => m.key === repliedKey) ? [repliedKey!, ...named.filter((key) => key !== repliedKey)] : named;
  const mentions = wanted.slice(0, MAX_MENTIONS).filter((key) => named.includes(key));
  const unmatched = unmatchedMentions(said, mem.data.members ?? []);
  const over = shownNames(mem.data.members ?? [], (key) => wanted.indexOf(key) >= MAX_MENTIONS);
  const reply = { mentions, ...(unmatched.length ? { unmatched } : {}), ...(over.length ? { over_limit: over } : {}) };
  const args = {
    ...who3, p_body: body, p_mentions: mentions, ...(replyTo ? { p_reply_to_seq: replyTo } : {}), p_ask_default: ASK_CARDS_DEFAULT, p_exec_default: EXEC_CARDS_DEFAULT,
  };
  const keyed = deps.clientId ? await deps.rpc("asn_relay_room_post_reply", { ...args, p_client_id: deps.clientId, p_reply: reply }) : null;
  const res = keyed && !rpcMissing(keyed.error)
    ? settle("asn_relay_room_post_reply", keyed)
    : await call(deps, replyTo ? "asn_relay_room_post_reply" : "asn_relay_room_post", args);
  if (isReply(res)) return res;
  if (deps.beforeRing) await deps.beforeRing(res.data.seq);
  const members = () => mem.data.members ?? [];
  if (res.data.duplicate === true) return await replayOf(deps.rpc, room, res.data, members);
  const topics: string[] = res.data.bell_topics ?? [];
  await Promise.all(topics.map((t, i) => deps.ring(t, { kind: "room" }, i === 0 ? { room, seq: res.data.seq, topics } : undefined)));
  deps.afterPost?.(room, res.data.seq);
  return { status: 200, body: { seq: res.data.seq, ...reply, ...await outOfCards(deps.rpc, room, res.data, members) } };
}

async function silentAiWake(
  deps: RoomDeps, node: string, agent: string | null, room: string, m: RoomMessage, members: RoomMember[], selfKey: string, before: RoomMessage[],
): Promise<{ for_me: boolean; wake?: Wake }> {
  const none = { for_me: false };
  try {
    const cands = silentCandidates(m, members);
    if (!cands.some((c) => c.key === selfKey)) return none;
    if (Array.isArray(m.wake_info)) return wakeFromStored(m.wake_info, selfKey); // 第一次存下的為準
    const rk = deps.rank;
    if (!rk) return none; // 沒開／沒設定：誰都不叫醒，也不存（開了之後下一位讀者還能算）
    const input: RankInput = {
      body: m.body,
      recent: before.map((x) => ({ from: x.from_name ?? x.from, body: x.body })),
      candidates: [...new Map(cands.map((x) => [wakeSortKey(x), { id: wakeSortKey(x), label: wakeSortKey(x) }])).values()],
    };
    const sc = await rk.score(`${room}:${m.seq}:silent:${input.candidates.map((c) => c.id).sort().join("|")}`, input);
    if (!sc) return none; // 逾時／出錯：不退回固定順位
    const entries = silentWakeInfo(cands, sc, rk.cfg.min);
    // 先存再決定：存不下來（舊後台、出錯）就不叫醒；兩人同時算時以資料庫存下的版本為準
    const res = await deps.rpc("asn_relay_room_wake_set", { p_node: node, p_agent: agent, p_room: room, p_seq: m.seq, p_info: entries });
    if (res.error || !Array.isArray(res.data?.wake_info)) return none;
    return wakeFromStored(res.data.wake_info, selfKey);
  } catch {
    return none;
  }
}

const SUMMARY_MAX = 500;
function requestSummary(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s.length > 0 && [...s].length <= SUMMARY_MAX && !NOT_ONE_LINE.test(s) ? s : null;
}

export function agentOf(params: Json, me: { id: string }): string | null | false {
  const agent = typeof params.as_agent === "string" && params.as_agent ? params.as_agent : typeof params.from_agent === "string" && params.from_agent ? params.from_agent : null;
  return agent && (agent.includes(WINDOW_SEP) || agent.length > 60 || isReservedSender(agent, me.id)) ? false : agent;
}

export async function handleNodeRoomAction(deps: RoomDeps, me: { id: string }, action: string, params: Json): Promise<Reply> {
  if (OWNER_ONLY_ACTIONS.has(action)) {
    return err(403, "forbidden", { detail: "建群組、改置頂、加人與移人只有使用者本人能在介面上做" });
  }
  const agent = agentOf(params, me);
  if (agent === false) return err(400, "bad_agent");
  const room = typeof params.room === "string" ? params.room : "";
  if (action !== "room_list" && action !== "room_confirm_status" && !ROOM_ID_RE.test(room)) return err(400, "bad_request");

  if (action === "room_confirm_request") {
    if (!agent) return err(400, "bad_agent");
    const kind = typeof params.kind === "string" ? params.kind : "";
    const summary = requestSummary(params.summary);
    if (!(CONFIRM_KINDS as readonly string[]).includes(kind)) return err(400, "bad_kind");
    if (summary === null) return err(400, "bad_request");
    const cid = parseClientId(params.client_id);
    if (!cid.ok) return err(400, "bad_client_id");
    const ask = { p_node: me.id, p_agent: agent, p_room: room, p_kind: kind, p_summary: summary };
    const keyed = cid.id ? await deps.rpc("asn_relay_group_confirm_request", { ...ask, p_client_id: cid.id }) : null;
    const r = keyed && !rpcMissing(keyed.error) ? settle("asn_relay_group_confirm_request", keyed) : await call(deps, "asn_relay_group_confirm_request", ask);
    if (isReply(r)) return r;
    if (r.data.duplicate !== true) {
      await Promise.all((r.data.bell_topics ?? []).map((t: string) => deps.ring(t)));
      deps.afterPost?.(room, replySeq(r.data.seq));
    }
    return { status: 200, body: { id: r.data.id, short: r.data.short, seq: r.data.seq, status: r.data.status } };
  }
  if (action === "room_card_use") {
    const partner = params.partner_id;
    if (typeof partner !== "string" || !PARTNER_ID_RE.test(partner)) return err(400, "bad_partner_id");
    const kind = params.kind;
    const seq = typeof params.seq === "string" && /^[0-9]{1,15}$/.test(params.seq) ? Number(params.seq) : params.seq;
    if ((kind !== "ask" && kind !== "exec") || typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) return err(400, "bad_request");
    const r = await call(deps, "asn_relay_room_card_use", {
      p_node: me.id, p_partner_id: partner, p_room: room, p_seq: seq, p_kind: kind, p_ask_default: ASK_CARDS_DEFAULT, p_exec_default: EXEC_CARDS_DEFAULT,
    });
    if (isReply(r)) return r;
    if (r.data.free === true) return { status: 200, body: { free: true } };
    return { status: 200, body: { remaining: r.data.remaining, ...(r.data.repeat === true ? { repeat: true } : {}), ...(r.data.refunded === true ? { refunded: true } : {}) } };
  }
  if (action === "room_card_request") {
    const partner = params.partner_id;
    if (typeof partner !== "string" || !PARTNER_ID_RE.test(partner)) return err(400, "bad_partner_id");
    const summary = requestSummary(params.summary);
    const seq = typeof params.seq === "string" && /^[0-9]{1,15}$/.test(params.seq) ? Number(params.seq) : params.seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 || summary === null) return err(400, "bad_request");
    const res = await deps.rpc("asn_relay_room_card_request", {
      p_node: me.id, p_partner_id: partner, p_room: room, p_seq: seq, p_summary: summary, p_exec_default: EXEC_CARDS_DEFAULT,
    });
    if (params.again === true && !res.error && res.data?.error === "already_requested" && typeof res.data.short === "string") {
      const { id, short, status, seq: at, summary: asked } = res.data;
      return { status: 200, body: { id, short, status, seq: at, summary: asked, repeat: true } };
    }
    const r = settle("asn_relay_room_card_request", res);
    if (isReply(r)) return r;
    if (r.data.free === true) return { status: 200, body: { free: true } };
    await Promise.all((r.data.bell_topics ?? []).map((t: string) => deps.ring(t)));
    deps.afterPost?.(room, replySeq(r.data.seq));
    return { status: 200, body: { id: r.data.id, short: r.data.short, status: r.data.status, seq: r.data.seq, exec: r.data.exec } };
  }
  if (action === "room_confirm_status") {
    if (!agent) return err(400, "bad_agent");
    const id = typeof params.id === "string" ? params.id : "";
    if (!UUID_RE.test(id)) return err(400, "bad_request");
    const cid = parseClientId(params.client_id);
    if (!cid.ok) return err(400, "bad_client_id");
    const look = { p_node: me.id, p_agent: agent, p_id: id, p_consume: params.consume !== "0" && params.consume !== false };
    const keyed = cid.id ? await deps.rpc("asn_relay_group_confirm_status", { ...look, p_client_id: cid.id }) : null;
    const r = keyed && !rpcMissing(keyed.error) ? settle("asn_relay_group_confirm_status", keyed) : await call(deps, "asn_relay_group_confirm_status", look);
    return isReply(r) ? r : { status: 200, body: r.data };
  }

  if (action === "room_list") {
    const r = await call(deps, "asn_relay_room_list", { p_node: me.id, p_owner: false });
    if (isReply(r)) return r;
    if (params.brief !== "1" || !Array.isArray(r.data?.rooms)) return { status: 200, body: r.data };
    return { status: 200, body: { ...r.data, rooms: r.data.rooms.map(({ id, name, created_at, last_seq, mine }: Json) => ({
      id, name, created_at, last_seq, mine: (mine ?? []).map((m: Json) => ({ member: m.member, read_seq: m.read_seq })),
    })) } };
  }
  if (action === "room_pin_get") {
    const r = await call(deps, "asn_relay_room_pin_get", { p_node: me.id, p_agent: agent, p_room: room, p_owner: false });
    return isReply(r) ? r : { status: 200, body: r.data };
  }
  if (action === "room_read") {
    const r = await call(deps, "asn_relay_room_read", {
      p_node: me.id, p_agent: agent, p_room: room, p_since: num(params.since), p_limit: num(params.limit),
      p_owner: false, p_tail: false, p_mark: params.mark === "1" || params.mark === true ? true : null,
    });
    if (isReply(r)) return r;
    if (room && typeof r.data.seen_seq === "number") deps.onSeen?.(room, r.data.seen_seq);
    const selfKey = r.data.key as string;
    const silentAi = (m: RoomMessage) => m.from_kind === "ai" && !(m.mentions ?? []).length;
    let messages = (r.data.messages ?? []).map((m: RoomMessage) => ({ ...m, for_me: shouldRespond(m, selfKey) && !silentAi(m) }));
    if (messages.some((m: RoomMessage & { for_me: boolean }) => m.for_me || (silentAi(m) && m.from !== selfKey && !m.is_seed))) {
      const mem = await deps.rpc("asn_relay_room_members", { p_node: me.id, p_agent: agent, p_room: room, p_owner: false });
      const members: RoomMember[] | null = !mem.error && Array.isArray(mem.data?.members) ? mem.data.members : null;
      if (members) {
        const out: (RoomMessage & { for_me: boolean; wake?: Wake })[] = [];
        for (let i = 0; i < messages.length; i++) {
          const m = messages[i] as RoomMessage & { for_me: boolean };
          if (isSilentAiMsg(m, members)) {
            if (m.from === selfKey) { out.push({ ...m, for_me: false }); continue; }
            const res = await silentAiWake(deps, me.id, agent, room, m, members, selfKey, messages.slice(Math.max(0, i - 6), i));
            out.push(res.wake ? { ...m, for_me: res.for_me, wake: res.wake } : { ...m, for_me: res.for_me });
            continue;
          }
          let scores: WakeScores | undefined;
          const woken = m.for_me ? wokenAis(m, members, selfKey) : null;
          if (woken && deps.rank) {
            const rk = deps.rank;
            const exempt = (x: RoomMember) => rk.cfg.exemptMentioned && (m.mentions ?? []).includes(x.key);
            // 只剩一位且他免評就不必問；其餘都問
            if (woken.length > 1 || woken.some((x) => !exempt(x))) {
              const input: RankInput = {
                body: m.body,
                recent: messages.slice(Math.max(0, i - 6), i).map((x: RoomMessage) => ({ from: x.from_name ?? x.from, body: x.body })),
                candidates: [...new Map(woken.map((x) => [wakeSortKey(x), { id: wakeSortKey(x), label: wakeSortKey(x) }])).values()],
                mentioned: (m.mentions ?? []).map((k: string) => members.find((x) => x.key === k)).filter(Boolean).map((x: RoomMember | undefined) => wakeSortKey(x as RoomMember)),
              };
              const sc = await rk.score(`${room}:${m.seq}:${input.candidates.map((c) => c.id).sort().join("|")}`, input);
              if (sc) scores = { scores: sc, min: rk.cfg.min, exemptMentioned: rk.cfg.exemptMentioned };
            }
          }
          const wake = m.for_me ? wakeOrder(m, members, selfKey, scores) : null;
          if (wake?.hold) noteHeld(1);
          // 第一次算出叫醒結果就存在訊息上（#231）：之後所有成員讀到同一份順序；後台只在尚未有值時寫入，失敗不影響讀取
          if (woken && (m as { wake_info?: unknown }).wake_info == null) {
            const info = wakeInfoOf(m, members, selfKey, scores);
            if (info?.length) {
              try { await deps.rpc("asn_relay_room_wake_set", { p_node: me.id, p_agent: agent, p_room: room, p_seq: m.seq, p_info: info }); } catch { /* 舊後台沒有這個函式也沒關係 */ }
            }
          }
          out.push(wake ? { ...m, wake } : m);
        }
        messages = out;
      }
    }
    messages = messages.map((m: RoomMessage & { for_me: boolean; wake?: Wake }) => withPaidAsk(withCardDefaults(m, "from_ask_cards", "from_exec_cards")));
    const brief = params.brief === "1";
    if (brief) messages = messages.map(({ read_by: _r, unread_by: _u, read_count: _c, read_total: _t, ...m }: Json) => m);
    return { status: 200, body: {
      messages, last_seq: r.data.last_seq,
      ...(!brief && Array.isArray(r.data.reads) ? { reads: r.data.reads } : {}),
      ...(!brief && Array.isArray(r.data.wakes) ? { wakes: r.data.wakes } : {}),
      ...(Array.isArray(r.data.my_cards) ? { my_cards: r.data.my_cards.map((c: Record<string, unknown>) => withCardDefaults(c, "ask", "exec")) } : {}),
      ...(Array.isArray(r.data.my_card_requests) ? { my_card_requests: r.data.my_card_requests.map((q: Record<string, unknown>) => withCardDefaults(q, "ask", "exec")) } : {}),
    } };
  }
  if (action === "room_post") {
    const body = typeof params.body === "string" ? storableText(params.body) : "";
    if (body.length < 1 || body.length > BODY_MAX) return err(400, "bad_body");
    const known = agent ? await deps.rosterHas(me.id, agent) : true;
    if (known === null) return err(500, "internal");
    if (!known) return err(403, "unknown_agent");
    return await postMessage(deps, { node: me.id, agent }, room, body, replySeq(params.reply_to));
  }
  return err(404, "not_found");
}

// ── 自動收入：視窗名（roster 上的名字，不含節點前綴）以群組設定的任一段開頭字串開頭就入群 ──
export const AUTO_PREFIX_MAX_LEN = 40;
export const AUTO_PREFIX_MAX_COUNT = 10;

// 驗證帳號擁有者設的開頭字串：每段 1～40 字、不可全空白、不含 ~、最多 10 段；不合格回 null。區分大小寫、不修剪、去重
export function validatePrefixes(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > AUTO_PREFIX_MAX_COUNT) return null;
  for (const p of v) {
    if (typeof p !== "string" || p.length < 1 || p.length > AUTO_PREFIX_MAX_LEN || p.trim() === "" || p.includes(WINDOW_SEP)) return null;
  }
  return [...new Set(v as string[])];
}

// 規則 × 視窗名 → 該入群的 {room, name}。一個視窗可同時符合多個群組；完整名稱「開頭」比對，不做任何其他解析
export function matchAutoJoins(rules: { room: string; prefixes: string[] }[], windows: string[]): { room: string; name: string }[] {
  const out: { room: string; name: string }[] = [];
  for (const r of rules) {
    const prefixes = (r.prefixes ?? []).filter((p) => typeof p === "string" && p !== "");
    for (const name of windows) {
      if (prefixes.some((p) => name.startsWith(p))) out.push({ room: r.room, name });
    }
  }
  return out;
}

// 套用某節點目前的視窗名單：符合的自動入群；原本自動入群、視窗已消失的標為離開（資料庫端處理）。出錯只記 log，不影響呼叫端
// skipLeave（#2498，名單這一輪有丟掉不合規條目時）：自動加入照常做，只跳過離開（#2501，資料庫帶 p_skip_leave: true），群組既有成員的資格與已讀位置都不動，下次全部合規時再照常處理。
// 預設不帶＝呼叫參數與以前完全相同（不多帶 p_skip_leave），舊資料庫也能用；帶 skipLeave 需要資料庫先跑 20261129100000_auto_apply_skip_leave.sql
export async function syncNodeAuto(deps: RoomDeps, node: string, windows: string[], opts: { skipLeave?: boolean } = {}): Promise<void> {
  try {
    const rules = await deps.rpc("asn_relay_room_auto_rules", { p_node: node });
    if (rules.error) throw rules.error;
    const joins = matchAutoJoins(rules.data ?? [], windows);
    const args: Record<string, unknown> = { p_node: node, p_joins: joins };
    if (opts.skipLeave) args.p_skip_leave = true;
    const res = await deps.rpc("asn_relay_room_auto_apply", args);
    if (res.error) throw res.error;
  } catch (e) {
    console.error("auto join sync failed", node, String(e));
  }
}

// 門鈴（不帶內容）：對 Supabase Realtime 廣播 bell
export async function ringBell(supabaseUrl: string, serviceKey: string, topic: string): Promise<void> {
  try {
    const r = await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ topic, event: "bell", payload: {}, private: false }] }),
    });
    if (!r.ok) console.error("bell failed", r.status, await r.text());
  } catch (e) {
    console.error("bell error", String(e));
  }
}
