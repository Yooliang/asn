// 夥伴 ID（#109 第一期）：ASN 內建橋回報視窗名單時，順便送來「名字＋session」，後端判斷是哪位夥伴並回傳夥伴 ID。
// 動作 partner_sync：節點取自金鑰（me.id），body 不收節點。規則在資料庫函式 asn_relay_partner_sync：
//   同 session 改名＝同一位；同名換 session＝同一位（記交接）；名字與 session 都換＝新夥伴；同台兩個同名＝不處理。
//   #2479 B2：視窗可以多帶 partner_id 宣告自己是哪位夥伴；資料庫認得（是這台的、整批只宣告一次）就以它為準，否則照上面的規則。
//   #2479 B7：視窗可以多帶 seq（送出陣列的位置），回應 partners[] 原樣帶回；名單裡有一筆帶 seq＝新做法：不用名字認既有的夥伴
//   （只認宣告與 session，認不到發新編號），可多帶 new_partner: true 表示確定是新夥伴。不帶 seq 的名單行為不變。
//   new_key（用戶端的暫時代號）只當去重鑰匙：宣告與 session 都認不到的列重送時，資料庫認出同一把鑰匙就回同一位，不另發
//   （有沒有帶 new_partner 都一樣）。
// 這個檔案做：格式整理（先擋掉、少打一次資料庫）、錯誤對應、以及規則的純函式版（decidePartner，測試用來釘住規則，
// 與 SQL 逐項對照；SQL 本身另有 tests/partner_id_pglite.test.mjs 實跑）。
import type { AuthUser } from "./account.ts";
import { signedUserId } from "./owner_sign.ts";

import { isReservedSender } from "./reserved_sender.ts";
export type RpcFn = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export const SESSION_RE = /^[A-Za-z0-9_-]{8,80}$/;
export const ENGINE_RE = /^[a-z][a-z0-9_-]{0,19}$/;
export const NAME_MAX = 60;
export const MODEL_MAX = 60;
export const WINDOWS_MAX = 100;
/** #2479 B7：seq 是送出陣列的位置，最大值 */
export const SEQ_MAX = WINDOWS_MAX - 1;
/** 舊名轉寄期（天），與資料庫 relay.partner_resolve 同 */
export const RENAME_FORWARD_DAYS = 7;

export interface PartnerWindow {
  name: string;
  session_id: string | null;
  engine: string | null;
  model: string | null;
  /** #2479 B2：視窗宣告的夥伴編號（選填）。沒帶或格式不對就沒有這個鍵；屬不屬於呼叫節點、有沒有重複由資料庫判斷 */
  partner_id?: string;
  /** #2479 B7：送出陣列的位置；只有新做法的名單才有，回應原樣帶回 */
  seq?: number;
  /** #2479 B7：確定是新夥伴；只有新做法、而且是 true 時才有這個鍵 */
  new_partner?: true;
  /** #2479 B7：去重鑰匙（用戶端的暫時代號），不是身分、不當收件地址；只有新做法才有 */
  new_key?: string;
}

/** 被丟掉的名字最多回幾筆、每筆最多幾字（與資料庫 asn_relay_partner_sync_core 的 dropped 相同） */
export const DROPPED_MAX = 20;
export const DROPPED_NAME_MAX = 80;

/**
 * 整理橋送來的名單（#2505）：名單本身不是陣列或超過 100 筆＝整份拒絕（回 null）；
 * 某一筆的名字不合規則（不是物件、名字不是字串、長度不在 1～60、含控制字元）＝只丟那一筆、其餘照收，被丟的原始名字記在 dropped（截 80 字、不是字串＝空字串）。
 * 被丟的那一筆若帶合規的對話編號（session_id），記在 released：資料庫要讓正在用這個對話編號的夥伴先讓出現名，
 * 同名的新視窗才不會被當成「同名＝同一位」接走它的編號（#2507 二審）。不帶或格式不對＝不記。
 * session／引擎／模型／夥伴編號格式不對只當沒帶。保留的寄件名不收但不算 dropped（既有行為）
 * #2479 B7：名單裡（過濾之前）有一筆帶 seq 鍵＝新做法，序號與三態格式不對的那一筆只丟那一筆、不記 released（規則見 badSeqOrState，
 * 與資料庫相同）。不是新做法時 new_partner、new_key 不看、不轉給資料庫
 */
export function parsePartnerSync(b: unknown, nodeId: string | null = null): { windows: PartnerWindow[]; dropped: string[]; released: string[] } | null {
  if (!b || typeof b !== "object") return null;
  const ws = (b as Record<string, unknown>).windows;
  if (!Array.isArray(ws) || ws.length > WINDOWS_MAX) return null;
  const out: PartnerWindow[] = [];
  const dropped: string[] = [];
  const released = new Set<string>();
  const drop = (name: unknown, o?: Record<string, unknown>) => {
    if (dropped.length < DROPPED_MAX) dropped.push(typeof name === "string" ? [...name].slice(0, DROPPED_NAME_MAX).join("") : "");
    if (o && typeof o.session_id === "string" && SESSION_RE.test(o.session_id)) released.add(o.session_id);
  };
  const strict = ws.some((w) => typeof w === "object" && w !== null && "seq" in w);
  for (const w of ws) {
    if (!w || typeof w !== "object" || Array.isArray(w)) { drop(null); continue; }
    const o = w as Record<string, unknown>;
    if (typeof o.name !== "string") { drop(o.name, o); continue; }
    const len = Array.from(o.name).length;
    if (len < 1 || len > NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(o.name)) { drop(o.name, o); continue; }
    if (isReservedSender(o.name, nodeId)) continue; // 寄件名保留字檢查（見 reserved_sender.ts）：保留的名字不收，其他視窗照常
    if (strict && badSeqOrState(o)) { drop(o.name); continue; } // 不把整筆交給 drop：這種錯不讓出名字
    const model = typeof o.model === "string" ? o.model.trim().slice(0, MODEL_MAX) : "";
    out.push({
      name: o.name,
      session_id: typeof o.session_id === "string" && SESSION_RE.test(o.session_id) ? o.session_id : null,
      engine: typeof o.engine === "string" && ENGINE_RE.test(o.engine) ? o.engine : null,
      model: model === "" ? null : model,
      ...(typeof o.partner_id === "string" && PARTNER_ID_RE.test(o.partner_id) ? { partner_id: o.partner_id } : {}),
      ...(strict ? { seq: o.seq as number } : {}),
      ...(strict && o.new_partner === true ? { new_partner: true as const } : {}),
      ...(strict && typeof o.new_key === "string" ? { new_key: o.new_key } : {}),
    });
  }
  // 收下的條目裡也有的對話編號以收下的為準，不讓出
  const kept = new Set(out.map((w) => w.session_id));
  return { windows: out, dropped, released: [...released].filter((s) => !kept.has(s)) };
}

/** #2479 B7 新做法一筆的格式不對：seq 缺或不是 0～SEQ_MAX 的整數；帶了 new_key 但格式不對；new_partner 不是布林；new_partner 是 true 又帶合格的 partner_id */
function badSeqOrState(o: Record<string, unknown>): boolean {
  if (typeof o.seq !== "number" || !Number.isInteger(o.seq) || o.seq < 0 || o.seq > SEQ_MAX) return true;
  if ("new_key" in o && !(typeof o.new_key === "string" && NEW_KEY_RE.test(o.new_key))) return true;
  if (!("new_partner" in o)) return false;
  if (typeof o.new_partner !== "boolean") return true;
  return o.new_partner && typeof o.partner_id === "string" && PARTNER_ID_RE.test(o.partner_id);
}

/** 資料庫回的 dropped（字串陣列）整理：非字串略過、最多 20 筆、每筆 80 字；沒有或格式不對＝空 */
function dbDropped(data: unknown): string[] {
  const l = (data as { dropped?: unknown } | null)?.dropped;
  if (!Array.isArray(l)) return [];
  return l.filter((d): d is string => typeof d === "string").slice(0, DROPPED_MAX).map((d) => [...d].slice(0, DROPPED_NAME_MAX).join(""));
}

/** 資料庫還沒套用這支函式（PostgREST 找不到函式／Postgres 42883）：當作後端不支援，對外是 404（橋會靜默停用） */
function rpcMissing(e: unknown): boolean {
  const o = e as { code?: unknown; message?: unknown } | null;
  if (!o) return false;
  if (o.code === "PGRST202" || o.code === "42883") return true;
  return typeof o.message === "string" && /could not find the function/i.test(o.message);
}

export async function handlePartnerSync(
  deps: { rpc: RpcFn },
  me: { id: string },
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const parsed = parsePartnerSync(body, me.id);
  if (parsed === null) return { status: 400, body: { error: "bad_request" } };
  const { windows, released } = parsed;
  // 被丟條目的對話編號（只有編號，不帶名字）一併交給資料庫讓出現名；沒有就送跟以前一樣的內容。名單上限 100 筆：每個輸入條目最多變成一筆，不會超過
  const p_windows = released.length ? [...windows, ...released.map((session_id) => ({ released: true, session_id }))] : windows;
  const { data, error } = await deps.rpc("asn_relay_partner_sync", { p_node: me.id, p_windows });
  if (error) {
    if (rpcMissing(error)) return { status: 404, body: { error: "not_found" } };
    console.error(error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = data as { error?: string; partners?: unknown } | null;
  if (d?.error === "not_found") return { status: 404, body: { error: "not_found" } };
  if (d?.error) return { status: 400, body: { error: d.error } };
  // #2505：有丟才多一個 dropped 鍵（Edge 先丟的加上資料庫又丟的；Edge 的規則與資料庫相同，正常情況資料庫不會再丟）；沒丟的回應與以前相同，舊版用戶端只讀 ok／partners
  const dropped = [...parsed.dropped, ...dbDropped(d)].slice(0, DROPPED_MAX);
  const partners = Array.isArray(d?.partners) ? d!.partners : [];
  return { status: 200, body: dropped.length ? { ok: true, partners, dropped } : { ok: true, partners } };
}

// ---- 第二期（#153）：指定接班、列出可被接班的夥伴。兩個動作都要本人簽章（x-asn-user）：節點金鑰 AI 視窗也拿得到，
// 但登入憑證只在 ASN 的 Rust 端，所以 AI 沒辦法替人把夥伴 ID 搬來搬去，也讀不到夥伴清單。
export const PARTNER_ID_RE = /^p_[0-9a-f]{20}$/;
/** #2479 B7：去重鑰匙（用戶端的暫時代號）的格式，與資料庫相同 */
export const NEW_KEY_RE = /^t_[0-9a-f]{20}$/;
const NODE_RE = /^[A-Za-z0-9_-]{1,32}$/;

/** 請求裡選填的夥伴編號：沒帶（沒有、null、空字串）回 null；格式對回編號；其他回 false（呼叫端整筆拒收，不退回用名字） */
export function optionalPartnerId(v: unknown): string | null | false {
  if (v === undefined || v === null || v === "") return null;
  return typeof v === "string" && PARTNER_ID_RE.test(v) ? v : false;
}

export interface SignedDeps {
  rpc: RpcFn;
  verifyJwt: (token: string) => Promise<AuthUser | null>;
}

/** 「這是某某的接班」請求：前任夥伴 ID、新視窗所在節點與名字；格式不對回 null */
export function parseSucceed(b: unknown, nodeId: string | null = null): { predecessor: string; node: string; name: string } | null {
  if (!b || typeof b !== "object") return null;
  const o = b as Record<string, unknown>;
  if (typeof o.predecessor !== "string" || !PARTNER_ID_RE.test(o.predecessor)) return null;
  if (typeof o.node !== "string" || !NODE_RE.test(o.node)) return null;
  if (typeof o.name !== "string") return null;
  const len = Array.from(o.name).length;
  if (len < 1 || len > NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(o.name)) return null;
  if (isReservedSender(o.name, nodeId)) return null; // 寄件名保留字檢查（見 reserved_sender.ts）
  return { predecessor: o.predecessor, node: o.node, name: o.name };
}

const SUCCEED_ERRORS: Record<string, number> = {
  bad_request: 400, forbidden: 403, not_found: 404, predecessor_live: 409,
};

export async function handlePartnerSucceed(
  deps: SignedDeps,
  me: { id: string },
  signHeader: string | null,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const q = parseSucceed(body, me.id);
  if (!q) return { status: 400, body: { error: "bad_request" } };
  const user = await signedUserId(deps.verifyJwt, signHeader);
  if (!user) return { status: 401, body: { error: "unauthorized" } };
  const { data, error } = await deps.rpc("asn_relay_partner_succeed", {
    p_user: user, p_caller: me.id, p_predecessor: q.predecessor, p_node: q.node, p_name: q.name,
  });
  if (error) {
    if (rpcMissing(error)) return { status: 404, body: { error: "not_found" } };
    console.error(error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = data as { error?: string; ok?: boolean } | null;
  if (d?.error) return { status: SUCCEED_ERRORS[d.error] ?? 400, body: { error: d.error } };
  return { status: 200, body: { ok: true } };
}

export async function handlePartnerList(
  deps: SignedDeps,
  me: { id: string },
  signHeader: string | null,
): Promise<{ status: number; body: unknown }> {
  const user = await signedUserId(deps.verifyJwt, signHeader);
  if (!user) return { status: 401, body: { error: "unauthorized" } };
  const { data, error } = await deps.rpc("asn_relay_partner_list", { p_user: user, p_caller: me.id });
  if (error) {
    if (rpcMissing(error)) return { status: 404, body: { error: "not_found" } };
    console.error(error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = data as { error?: string; partners?: unknown } | null;
  if (d?.error === "forbidden") return { status: 403, body: { error: "forbidden" } };
  if (d?.error) return { status: 400, body: { error: d.error } };
  return { status: 200, body: { partners: Array.isArray(d?.partners) ? d!.partners : [] } };
}

// ---- 規則的純函式版（與 SQL 逐項對照，供測試釘住；後端實際判斷在資料庫函式） ----

export interface PartnerRec {
  id: string;
  name: string | null;
  session: string | null;
  /** 歷任 session（含目前） */
  sessions: string[];
  oldNames: Array<{ name: string; at: number }>;
}

export type Decision =
  | { kind: "same" }
  | { kind: "rename"; id: string; from: string | null }
  | { kind: "handoff"; id: string; from: string | null }
  | { kind: "new" }
  | { kind: "blocked" };

/**
 * 一個視窗（name、session）對上同一節點現有夥伴，依 #109 規則判斷；dupName＝同台同時有兩個同名。
 * partners 是這個節點的夥伴；w.partnerId＝視窗宣告的夥伴編號（#2479 B2），在裡面就以它為準。
 * claimed＝同一批裡認得的宣告（整批只宣告一次的）：沒宣告的視窗不用 session 拿走它們。
 * w.seq 有值＝新做法（#2479 B7）：宣告與 session 都認不到就是新夥伴，不看名字。去重鑰匙（new_key）不在這個純函式版裡。
 */
export function decidePartner(
  partners: PartnerRec[],
  w: { name: string; session: string | null; partnerId?: string; seq?: number },
  dupName = false,
  claimed: readonly string[] = [],
): Decision {
  if (dupName) return { kind: "blocked" };
  const declared = w.partnerId ? partners.find((p) => p.id === w.partnerId) : undefined;
  const matched = declared ?? (w.session ? partners.find((p) => p.sessions.includes(w.session!) && !claimed.includes(p.id)) : undefined);
  if (matched) {
    if (matched.name !== w.name) return { kind: "rename", id: matched.id, from: matched.name };
    return w.session && matched.session !== w.session ? { kind: "handoff", id: matched.id, from: matched.session } : { kind: "same" };
  }
  const byName = w.seq === undefined ? partners.find((p) => p.name === w.name) : undefined;
  if (byName) {
    if (w.session && byName.session !== w.session) return { kind: "handoff", id: byName.id, from: byName.session };
    return { kind: "same" };
  }
  return { kind: "new" };
}

/** 寄信時名字 → 夥伴：目前的名字優先，其次轉寄期內的舊名（最近改的優先） */
export function resolvePartner(partners: PartnerRec[], name: string, now: number): string | null {
  const cur = partners.find((p) => p.name === name);
  if (cur) return cur.id;
  const win = RENAME_FORWARD_DAYS * 86_400_000;
  let best: { id: string; at: number } | null = null;
  for (const p of partners) {
    for (const o of p.oldNames) {
      if (o.name === name && now - o.at < win && (!best || o.at > best.at)) best = { id: p.id, at: o.at };
    }
  }
  return best?.id ?? null;
}
