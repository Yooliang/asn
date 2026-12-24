// 真人好友與群組 第 1a 期：「人」的群組動作（建群組、邀請、接受邀請、一對一升級成群組、退出、帶自己的 AI、主持人確認）。
// 規格：docs/design/HUMANS-AND-GROUPS.md 第 0、2.2、2.3、2.5.1 節。資料與權限的最後一道關在 migrations/20261023170200_groups_p1a_actions.sql。
// 這裡負責：沒有本人簽章（x-asn-user）在打資料庫之前就 401；節點金鑰單獨一律進不來（AI 拿得到金鑰、拿不到登入憑證）；輸入整理與第一層格式檢查；
// 邀請碼只在建立當下回給呼叫者一次（資料庫只存雜湊）；寫入後對所有成員節點敲門鈴；錯誤碼對應中文。

// deno-lint-ignore no-explicit-any
type Json = any;

import { hasControl } from "./control_chars.ts";
import { NODE_ID_RE as NODE_ID, ROOM_ID_RE as ROOM_ID, UUID_RE as UUID } from "./id_format.ts";
import { liffOrigins } from "./liff_login.ts";
import { PARTNER_ID_RE } from "./partner_name.ts";
import { ASK_CARDS_DEFAULT, CARDS_MAX, EXEC_CARDS_DEFAULT, withCardDefaults } from "./card_quota.ts";
import { replySeq } from "./rooms.ts";

export const GROUP_ACTIONS = new Set([
  "group_create", "group_invite_create", "group_invite_revoke", "group_invite_preview", "group_invite_accept",
  "group_upgrade", "group_leave", "group_ai_add", "group_ai_remove", "group_allow_others",
  "group_confirm_decide", "group_confirm_list", "group_rename", "group_note_list", "group_card_grant", "group_card_submit",
  "group_card_default_set", "group_card_empty_list", "group_card_find", "group_member_remove", "group_member_update",
]);

export type Reply = { status: number; body: Json };
export type GroupDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }>;
  ring: (topic: string) => Promise<void>;
  signedUser: () => Promise<string | null>;
  sha256Hex: (s: string) => Promise<string>;
  newCode: () => string;
  web?: boolean;
  liffInviteBase?: string | null;
  afterPost?: (room: string, seq: number | null) => void;
};

export const INVITE_LINK_BASE = "https://myasn.app/i/";
export const INVITE_CODE_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const SEED_DEFAULT = 40;
export const SEED_MAX = 50;

const ERROR_TEXT: Record<string, string> = {
  unauthorized: "請先登入，才能使用群組",
  forbidden: "這個動作只有使用者本人能做",
  not_member: "你不在這個群組裡",
  view_only: "你在這個群組只能觀看，不能發言",
  not_found: "找不到（可能已被移除）",
  bad_request: "資料格式不對",
  bad_member: "這位夥伴不在你的名單裡，帶不進來",
  bad_kind: "不認得的危險操作類別",
  id_taken: "群組代號重複，請再試一次",
  room_limit: "你建立或參加的群組已達上限",
  member_limit: "群組人數已達上限",
  rate_limited: "操作太頻繁，稍後再試",
  invalid_invite: "邀請碼不正確",
  invite_used: "這個邀請已經被使用過了",
  invite_expired: "這個邀請已過期（只有 24 小時）",
  invite_revoked: "這個邀請已被撤銷",
  own_invite: "不能接受自己發出的邀請",
  already_member: "你已經在這個群組裡了",
  no_account: "請先登入 ASN 並建立帳號",
  host_must_transfer: "你是主持人，群組裡還有其他真人，請先請他們離開或封存群組",
  already_decided: "這個請求已經處理過了",
  expired: "這個請求已過期",
  no_host: "這個群組找不到主持人",
  not_host: "只有建立群組的人可以改名",
  not_host_remove: "只有主持人可以把人移出群組",
  not_inviter: "只有邀請這位的人可以改他的身分備註",
  line_invite_off: "邀請 LINE 用戶還沒開放",
  perm_over_max: "這個權限還沒開放，目前只能給「只看」",
  perm_web_denied: "在網頁上邀請，最高只能給「能問」",
  consent_required: "給「只看」以上的權限，要先勾選同意",
  cards_over_max: "補完會超過卡片上限，請少補一點",
  card_empty: "執行卡用完了，請找這位 AI 的主人補卡",
  ai_left: "這位 AI 已經離開群組了",
  internal: "伺服器發生錯誤",
};
export const groupErrorText = (code: string) => ERROR_TEXT[code] ?? "操作失敗";
const STATUS: Record<string, number> = {
  unauthorized: 401, forbidden: 403, not_member: 403, view_only: 403, not_found: 404, invalid_invite: 404,
  invite_used: 410, invite_expired: 410, invite_revoked: 410, expired: 410,
  id_taken: 409, room_limit: 409, member_limit: 409, already_member: 409, no_account: 409, host_must_transfer: 409,
  already_decided: 409, no_host: 409, not_host: 403, not_host_remove: 403, not_inviter: 403, rate_limited: 429, internal: 500,
  line_invite_off: 409, perm_over_max: 403, perm_web_denied: 403, consent_required: 400, cards_over_max: 409, card_empty: 409, ai_left: 409,
};
export const groupFail = (code: string): Reply => ({ status: STATUS[code] ?? 400, body: { error: code, detail: groupErrorText(code) } });

/** 資料庫的 bad_member 帶了是哪一位（成員鍵）：說明寫出夥伴名字（不含節點），成員鍵放 scope。
 * 用戶端（relay/client.rs）只會把 error 與 scope 帶到畫面，畫面拿成員鍵對回自己清單上的名字 */
const badMember = (key: unknown): Reply => {
  if (!validWindowKey(key)) return groupFail("bad_member");
  return { status: 400, body: { error: "bad_member", scope: key, detail: `「${key.slice(key.indexOf("~") + 1)}」不在你的名單裡，帶不進來` } };
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const room = (v: unknown) => (typeof v === "string" && ROOM_ID.test(v) ? v : null);

/** 視窗成員鍵：「節點~視窗名」，恰好一個 ~、不以 ~ 開頭、不含控制字元 */
export function validWindowKey(k: unknown): k is string {
  if (typeof k !== "string" || k.length < 3 || k.length > 120) return false;
  const i = k.indexOf("~");
  return i > 0 && i === k.lastIndexOf("~") && i < k.length - 1 && !hasControl(k);
}
const keyList = (v: unknown, max: number): string[] | null => {
  if (!Array.isArray(v) || v.length > max) return null;
  return v.every(validWindowKey) ? [...new Set(v as string[])] : null;
};

const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const badGroupName = (name: string) => name.length === 0 || [...name].length > 60 || NOT_ONE_LINE.test(name);

// 本人簽章過的讀寫：發言照舊帶 p_signed_user；讀、列表、成員清單改呼叫帶簽章的新函式（asn_relay_group_*），
// 沒簽章時照舊呼叫原函式（簽章不變、行為與以前相同）
const SIGNED_TARGET: Record<string, string> = {
  asn_relay_room_post: "asn_relay_room_post",
  asn_relay_room_post_reply: "asn_relay_room_post_reply",
  asn_relay_room_read: "asn_relay_group_read",
  asn_relay_room_list: "asn_relay_group_list",
  asn_relay_room_members: "asn_relay_group_members",
};
export function signedRpc(
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }>, signed: string,
) {
  return (fn: string, args: Record<string, unknown>) => {
    const target = SIGNED_TARGET[fn];
    return target ? rpc(target, { ...args, p_signed_user: signed }) : rpc(fn, args);
  };
}

export const inviteLink = (code: string) => INVITE_LINK_BASE + code;

export const MEMBER_PERMS = ["view", "ask", "do"] as const;
export type MemberPerm = typeof MEMBER_PERMS[number];
export const MEMBER_PERM_MAX: MemberPerm = "view";
export const WEB_PERM_MAX: MemberPerm = "ask";
export const AI_NOTE_MAX = 50;
export const CONSENT_VERSION = "2993-v9";
export { ASK_CARDS_DEFAULT, CARDS_MAX, EXEC_CARDS_DEFAULT } from "./card_quota.ts";
export const LIFF_INVITE_ORIGIN = "https://liff.line.me/";
export const LIFF_INVITE_PATH = "/i/";
export const LIFF_ROOM_PATH = "/c/";
export const LIFF_ID_RE = /^[0-9]{6,12}-[A-Za-z0-9]{6,12}$/;

const permRank = (p: MemberPerm) => MEMBER_PERMS.indexOf(p);
const isPerm = (v: unknown): v is MemberPerm => typeof v === "string" && (MEMBER_PERMS as readonly string[]).includes(v);

export function memberPermCheck(perm: unknown, opts: { web: boolean; consent: boolean; max?: MemberPerm }): string | null {
  if (perm === undefined || perm === null) return null;
  if (!isPerm(perm)) return "bad_request";
  const r = permRank(perm);
  if (opts.web && r > permRank(WEB_PERM_MAX)) return "perm_web_denied";
  if (r > permRank(opts.max ?? MEMBER_PERM_MAX)) return "perm_over_max";
  if (r > permRank("view") && !opts.consent) return "consent_required";
  return null;
}

const cardCount = (v: unknown, dflt: number): number | false => {
  if (v === undefined || v === null) return dflt;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= CARDS_MAX ? v : false;
};

export function inviteCards(ask: unknown, exec: unknown, dflt = { ask: ASK_CARDS_DEFAULT, exec: EXEC_CARDS_DEFAULT }): { ask: number; exec: number } | false {
  const a = cardCount(ask, dflt.ask), e = cardCount(exec, dflt.exec);
  return a === false || e === false ? false : { ask: a, exec: e };
}

const NOTE_STRIP = new RegExp(NOT_ONE_LINE.source, "gu");
export function cleanAiNote(v: unknown): string | null | false {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return false;
  const s = v.replace(NOTE_STRIP, "").trim();
  if ([...s].length > AI_NOTE_MAX) return false;
  return s.length > 0 ? s : null;
}

export function liffInviteBase(env: (k: string) => string | undefined): string | null {
  const id = (env("ASN_LIFF_ID") ?? "").trim();
  return liffOrigins(env).length > 0 && LIFF_ID_RE.test(id) ? LIFF_INVITE_ORIGIN + id + LIFF_INVITE_PATH : null;
}

export function liffRoomUrl(env: (k: string) => string | undefined): ((room: string) => string | null) | null {
  const base = liffInviteBase(env);
  if (!base) return null;
  const root = base.slice(0, -LIFF_INVITE_PATH.length) + LIFF_ROOM_PATH;
  return (room) => ROOM_ID.test(room) ? root + room : null;
}

export const CARD_FIND_MAX = 40;

const cardCountOr = (v: unknown, fallback: number) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= CARDS_MAX ? v : fallback;

export const inviteCaps = (liffBase: string | null, mine: { ask?: unknown; exec?: unknown } | null = null) => ({
  line_invite: liffBase !== null, perm_max: MEMBER_PERM_MAX,
  ask_cards_default: cardCountOr(mine?.ask, ASK_CARDS_DEFAULT), exec_cards_default: cardCountOr(mine?.exec, EXEC_CARDS_DEFAULT),
});

export async function myCardDefaults(rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: Json }>, node: string): Promise<{ ask: unknown; exec: unknown } | null> {
  try {
    const { data, error } = await rpc("asn_relay_card_default_get", { p_node: node });
    if (error) {
      console.warn("asn_relay_card_default_get", error);
      return null;
    }
    if (!isObj(data)) {
      console.warn("asn_relay_card_default_get", "bad_shape", data);
      return null;
    }
    return { ask: data.ask, exec: data.exec };
  } catch (e) {
    console.warn("asn_relay_card_default_get", e);
    return null;
  }
}

export function clampSeed(v: unknown): number | null {
  if (v === undefined || v === null) return SEED_DEFAULT;
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.min(Math.max(Math.trunc(v), 0), SEED_MAX);
}

export async function handleGroupAction(deps: GroupDeps, me: { id: string }, action: string, body: unknown): Promise<Reply> {
  if (!GROUP_ACTIONS.has(action)) return groupFail("not_found");
  // 一律先驗本人簽章；沒簽章（例如 AI 只有節點金鑰）在打資料庫之前就 401
  const user = await deps.signedUser();
  if (!user) return groupFail("unauthorized");
  const b = isObj(body) ? body : {};
  const base = { p_user: user, p_node: me.id };

  const run = async (fn: string, args: Record<string, unknown>, shape?: (d: Json) => Json): Promise<Reply> => {
    const { data, error } = await deps.rpc(fn, args);
    if (error) { console.error(fn, error); return groupFail("internal"); }
    if (data?.error === "cards_over_max") {
      const f = groupFail("cards_over_max");
      return { ...f, body: { ...f.body as Record<string, unknown>, max: data.max, remaining: data.remaining } };
    }
    if (data?.error) return data.error === "bad_member" ? badMember(data.member) : groupFail(String(data.error));
    for (const t of (data?.bell_topics ?? []) as string[]) await deps.ring(t);
    const out = { ...data };
    delete out.bell_topics;
    return { status: 200, body: shape ? shape(out) : out };
  };
  const posted = (r: Reply, room: unknown): Reply => {
    if (r.status === 200 && typeof room === "string" && ROOM_ID.test(room)) deps.afterPost?.(room, replySeq(r.body?.seq));
    return r;
  };

  switch (action) {
    case "group_create": {
      const name = typeof b.name === "string" ? b.name.trim() : "";
      const ai = b.ai === undefined ? [] : keyList(b.ai, 20);
      if (badGroupName(name) || ai === null) return groupFail("bad_request");
      return await run("asn_relay_group_create", { ...base, p_name: name, p_ai: ai });
    }
    case "group_invite_create": {
      const kind = b.kind;
      if (kind !== "room" && kind !== "conversation") return groupFail("bad_request");
      const seed = clampSeed(b.seed);
      if (seed === null) return groupFail("bad_request");
      let args: Record<string, unknown>;
      if (kind === "room") {
        const r = room(b.room);
        if (!r) return groupFail("bad_request");
        args = { p_room: r, p_src_node: null, p_src_agent: null };
      } else {
        const node = b.node === undefined ? me.id : b.node;
        const agent = b.agent === undefined || b.agent === null || b.agent === "" ? null : b.agent;
        if (typeof node !== "string" || !NODE_ID.test(node)) return groupFail("bad_request");
        if (agent !== null && (typeof agent !== "string" || agent.length > 60 || agent.includes("~"))) return groupFail("bad_request");
        args = { p_room: null, p_src_node: node, p_src_agent: agent };
      }
      const invitee = b.invitee === undefined || b.invitee === null ? "asn" : b.invitee;
      if (invitee !== "asn" && invitee !== "line") return groupFail("bad_request");
      if (b.consent !== undefined && typeof b.consent !== "boolean") return groupFail("bad_request");
      const consent = b.consent === true;
      const note = cleanAiNote(b.ai_note);
      if (note === false) return groupFail("bad_request");
      const permErr = memberPermCheck(b.perm, { web: deps.web === true, consent });
      if (permErr) return groupFail(permErr);
      let cards = inviteCards(b.ask_cards, b.exec_cards);
      if (cards === false) return groupFail("bad_request");
      if (b.ask_cards === undefined || b.ask_cards === null || b.exec_cards === undefined || b.exec_cards === null) {
        const mine = await myCardDefaults(deps.rpc, me.id);
        cards = inviteCards(b.ask_cards, b.exec_cards, { ask: cardCountOr(mine?.ask, ASK_CARDS_DEFAULT), exec: cardCountOr(mine?.exec, EXEC_CARDS_DEFAULT) });
        if (cards === false) return groupFail("bad_request");
      }
      const liff = deps.liffInviteBase ?? null;
      if (invitee === "line" && !liff) return groupFail("line_invite_off");
      const code = deps.newCode();
      const r = await run("asn_relay_group_invite_create", {
        ...base, p_kind: kind, ...args, p_seed: seed, p_code_hash: await deps.sha256Hex(code),
        p_invitee: invitee, p_perm: isPerm(b.perm) ? b.perm : null, p_ai_note: note, p_consent_version: consent ? CONSENT_VERSION : null,
        p_ask_cards: cards.ask, p_exec_cards: cards.exec,
      });
      if (r.status !== 200) return r;
      const lineLink = liff ? liff + code : null;
      return { status: 200, body: { ...r.body, code, link: invitee === "line" && lineLink ? lineLink : inviteLink(code), ...(lineLink ? { line_link: lineLink } : {}) } };
    }
    case "group_invite_revoke": {
      if (typeof b.id !== "string" || !UUID.test(b.id)) return groupFail("bad_request");
      return await run("asn_relay_group_invite_revoke", { ...base, p_id: b.id });
    }
    case "group_invite_preview":
    case "group_invite_accept": {
      if (typeof b.code !== "string" || !INVITE_CODE_RE.test(b.code)) return groupFail("bad_request");
      const fn = action === "group_invite_preview" ? "asn_relay_group_invite_preview" : "asn_relay_group_invite_accept";
      const r = await run(fn, { ...base, p_code_hash: await deps.sha256Hex(b.code) });
      return action === "group_invite_accept" && r.body?.joined !== true ? posted(r, r.body?.room_id) : r;
    }
    case "group_upgrade": {
      const node = b.node === undefined ? me.id : b.node;
      const agent = b.agent === undefined || b.agent === null || b.agent === "" ? null : b.agent;
      const extra = keyList(b.extra, 10);
      const seed = clampSeed(b.seed);
      const name = b.name === undefined || b.name === null ? null : typeof b.name === "string" ? b.name.trim() || null : false;
      if (typeof node !== "string" || !NODE_ID.test(node) || (agent !== null && (typeof agent !== "string" || agent.length > 60 || agent.includes("~")))
        || !extra || extra.length < 1 || seed === null || name === false || (typeof name === "string" && badGroupName(name))) {
        return groupFail("bad_request");
      }
      const r = await run("asn_relay_group_upgrade", { ...base, p_src_node: node, p_src_agent: agent, p_seed: seed, p_name: name, p_extra: extra });
      return posted(r, r.body?.id);
    }
    case "group_rename": {
      const r = room(b.room);
      const name = typeof b.name === "string" ? b.name.trim() : "";
      if (!r || badGroupName(name)) return groupFail("bad_request");
      return posted(await run("asn_relay_group_rename", { ...base, p_room: r, p_title: name }), r);
    }
    case "group_leave": {
      const r = room(b.room);
      if (!r) return groupFail("bad_request");
      return posted(await run("asn_relay_group_leave", { ...base, p_room: r }), r);
    }
    case "group_ai_add": {
      const r = room(b.room);
      const keys = keyList(b.keys, 10);
      if (!r || !keys || keys.length < 1) return groupFail("bad_request");
      return posted(await run("asn_relay_group_ai_add", { ...base, p_room: r, p_keys: keys }), r);
    }
    case "group_member_remove": {
      const r = room(b.room);
      const m = typeof b.member === "string" ? /^x:(.+)$/.exec(b.member) : null;
      if (!r || !m || !UUID.test(m[1])) return groupFail("bad_request");
      return posted(await run("asn_relay_group_member_remove", { ...base, p_room: r, p_ref: m[1] }), r);
    }
    case "group_member_update": {
      const r = room(b.room);
      const m = typeof b.member === "string" ? /^x:(.+)$/.exec(b.member) : null;
      if (!r || !m || !UUID.test(m[1]) || b.ai_note === undefined || b.perm !== undefined || b.consent !== undefined) return groupFail("bad_request");
      const note = cleanAiNote(b.ai_note);
      if (note === false) return groupFail("bad_request");
      return await run("asn_relay_group_member_update", { ...base, p_room: r, p_ref: m[1], p_ai_note: note });
    }
    case "group_ai_remove": {
      const r = room(b.room);
      if (!r || !validWindowKey(b.key)) return groupFail("bad_request");
      return posted(await run("asn_relay_group_ai_remove", { ...base, p_room: r, p_key: b.key }), r);
    }
    case "group_allow_others": {
      const r = room(b.room);
      if (!r || !validWindowKey(b.key) || typeof b.allow !== "boolean") return groupFail("bad_request");
      return await run("asn_relay_group_allow_others", { ...base, p_room: r, p_key: b.key, p_allow: b.allow });
    }
    case "group_confirm_decide": {
      const r = room(b.room);
      if (!r || typeof b.id !== "string" || !UUID.test(b.id) || typeof b.approve !== "boolean") return groupFail("bad_request");
      return posted(await run("asn_relay_group_confirm_decide", { ...base, p_room: r, p_id: b.id, p_approve: b.approve }), r);
    }
    case "group_confirm_list": {
      const r = room(b.room);
      if (!r) return groupFail("bad_request");
      return await run("asn_relay_group_confirm_list", { ...base, p_room: r });
    }
    case "group_note_list": {
      const r = room(b.room);
      if (!r) return groupFail("bad_request");
      return await run("asn_relay_group_note_list", { ...base, p_room: r }, (d) => ({
        ...d,
        ...(Array.isArray(d.notes) ? { notes: d.notes.map((n: Json) => Array.isArray(n?.cards) ? { ...n, cards: n.cards.map((c: Json) => withCardDefaults(c, "ask", "exec")) } : n) } : {}),
      }));
    }
    case "group_card_empty_list": {
      const mine = await myCardDefaults(deps.rpc, me.id);
      const defaults = { ask: cardCountOr(mine?.ask, ASK_CARDS_DEFAULT), exec: cardCountOr(mine?.exec, EXEC_CARDS_DEFAULT) };
      return await run("asn_relay_group_card_empty_list", base, (d) => ({ ...d, defaults }));
    }
    case "group_card_find": {
      const q = typeof b.q === "string" ? b.q.trim() : "";
      if (q.length < 1 || [...q].length > CARD_FIND_MAX || hasControl(q)) return groupFail("bad_request");
      return await run("asn_relay_group_card_find", { ...base, p_q: q }, (d) => ({
        ...d,
        ...(Array.isArray(d.people) ? { people: d.people.map((h: Json) => Array.isArray(h?.cards) ? { ...h, cards: h.cards.map((c: Json) => withCardDefaults(c, "ask", "exec")) } : h) } : {}),
      }));
    }
    case "group_card_default_set": {
      const ok = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= CARDS_MAX;
      if (!ok(b.ask) || !ok(b.exec)) return groupFail("bad_request");
      return await run("asn_relay_group_card_default_set", { ...base, p_ask: b.ask, p_exec: b.exec, p_max: CARDS_MAX });
    }
    case "group_card_grant": {
      const r = room(b.room);
      const n = b.count;
      if (!r || typeof b.member !== "string" || !/^(~u|x):/.test(b.member) || !UUID.test(b.member.slice(b.member.indexOf(":") + 1)) || (b.kind !== "ask" && b.kind !== "exec")) return groupFail("bad_request");
      if (typeof b.ai !== "string" || !PARTNER_ID_RE.test(b.ai)) return groupFail("bad_request");
      const set = b.set === true;
      if (typeof n !== "number" || !Number.isInteger(n) || n < (set ? 0 : 1) || n > CARDS_MAX) return groupFail("bad_request");
      return posted(await run("asn_relay_group_card_grant", {
        ...base, p_room: r, p_member: b.member, p_ai_partner: b.ai, p_kind: b.kind, p_count: n, p_max: CARDS_MAX, p_set: set,
        p_ask_default: ASK_CARDS_DEFAULT, p_exec_default: EXEC_CARDS_DEFAULT,
      }), r);
    }
    case "group_card_submit": {
      const r = room(b.room);
      if (!r || typeof b.id !== "string" || !UUID.test(b.id) || typeof b.submit !== "boolean") return groupFail("bad_request");
      return posted(await run("asn_relay_group_card_submit", { ...base, p_room: r, p_id: b.id, p_submit: b.submit, p_exec_default: EXEC_CARDS_DEFAULT }), r);
    }
  }
  return groupFail("not_found");
}
