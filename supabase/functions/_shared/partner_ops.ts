// 遠端管理夥伴視窗（詳情、改名、切換模型、關閉、轉交下一任、喚醒；設計見 docs/design/PARTNER-OPS.md）共用邏輯。
// 寫法與 launch.ts 同形：最後一道關在 migrations/20261022120000_partner_ops.sql 的函式（本人簽章、擁有節點、名單、開放、名字、忙碌、每小時上限、保護名單）；
// 這裡負責：沒簽章在打資料庫之前就 401、輸入整理與第一層格式檢查、節點動作的分派、錯誤碼對應。電腦端執行前還會再驗一次。

// deno-lint-ignore no-explicit-any
type Json = any;

import { LAUNCH_NAME_RE, NODE_ID_RE, type LaunchDeps, type Reply } from "./launch.ts";
import { clientIdArg } from "./send_client_id.ts";
import { isValidModelId } from "./model_id.ts";
import { isReservedSender } from "./reserved_sender.ts";
import { PARTNER_ID_RE, PARTNER_NAME_MAX } from "./partner_name.ts";
import { rpcCall } from "./rpc_call.ts";
import { hasControl } from "./control_chars.ts";
import { UUID_RE } from "./id_format.ts";

export const PARTNER_OPS = ["info", "rename", "model", "close", "handover", "resume", "restart", "remove", "interrupt", "new_chat"] as const;
export const NOTE_MAX = 1000;
export const RESULT_MAX_BYTES = 4096;
const EFFORT_RE = /^[a-z]{1,16}$/;
const STAGE_RE = /^stage:[a-z]{1,20}(:[0-9]{1,3})?$/;

const ERROR_TEXT: Record<string, string> = {
  unauthorized: "請先登入，才能管理夥伴視窗",
  forbidden: "只有使用者本人能管理夥伴視窗",
  not_found: "找不到這個視窗（可能剛關掉，或這台電腦不在線）",
  no_launcher: "這台電腦沒有開放遠端管理視窗",
  bad_name: `新名字只能用英數、連字號、中文，1～${PARTNER_NAME_MAX} 字，不能以連字號開頭`,
  bad_model: "模型名稱只能用英數與 . _ : / @ + [ ] -，開頭要是英數，1～100 字",
  bad_effort: "思考強度的格式不對",
  bad_note: `補充的話最多 ${NOTE_MAX} 字`,
  name_taken: "這台電腦已經有同名的視窗（或剛用過），換個名字",
  busy: "這個視窗還有一個操作在進行中，等它完成再試",
  rate_limited: "這台電腦這個小時管理太多次了，稍後再試",
  protected: "ASN 通知與 ASN 自己的視窗不能這樣操作",
  already_online: "這位夥伴已經在線上，不需要喚醒",
  no_session: "這位夥伴沒有可接回的對話紀錄，只能開新的夥伴",
  not_claude: "這位夥伴用的引擎還不能喚醒",
  device_offline: "那台電腦的 ASN 沒有開著，叫不醒",
  no_usage: "這位夥伴還沒有用量資料，沒辦法重新起算",
  bad_request: "資料格式不對",
  internal: "伺服器發生錯誤",
};
export const partnerOpErrorText = (code: string) => ERROR_TEXT[code] ?? "操作失敗";
const STATUS: Record<string, number> = {
  unauthorized: 401, forbidden: 403, protected: 403, not_found: 404, no_launcher: 409, name_taken: 409, busy: 409, already_online: 409, no_session: 409, not_claude: 409, device_offline: 409, no_usage: 409, rate_limited: 429, internal: 500,
};
export const fail = (code: string): Reply => ({ status: STATUS[code] ?? 400, body: { error: code, detail: partnerOpErrorText(code) } });

export type PartnerOpRequest = {
  node: string; name: string | null; partner_id?: string; op: (typeof PARTNER_OPS)[number];
  new_name: string | null; model: string | null; effort?: string; note: string | null; with_handoff?: true;
};


// 目標怎麼指（管理視窗與封存共用）：夥伴編號（有帶的話資料庫以它為準）或視窗名字，至少要有一個。
// 編號格式不對整筆拒收，不退回用名字。
function parseTarget(name: unknown, partnerId: unknown): { name: string | null; partner_id: string | null } | null {
  const pid = partnerId == null || partnerId === "" ? null : partnerId;
  if (pid !== null && (typeof pid !== "string" || !PARTNER_ID_RE.test(pid))) return null;
  const nameOk = typeof name === "string" && name.length >= 1 && name.length <= 80 && !hasControl(name);
  if (pid === null && !nameOk) return null;
  return { name: nameOk ? name : null, partner_id: pid };
}

// 第一層格式檢查（不查資料庫）；多餘的欄位一律丟掉，只有該動作用得到的欄位會留下
export function parsePartnerOp(b: Json): PartnerOpRequest | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "bad_request" };
  const { node, name, partner_id, op } = b;
  if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { error: "bad_request" };
  const target = parseTarget(name, partner_id);
  if (!target) return { error: "bad_request" };
  if (typeof op !== "string" || !(PARTNER_OPS as readonly string[]).includes(op)) return { error: "bad_request" };
  const out: PartnerOpRequest = {
    node, name: target.name, ...(target.partner_id ? { partner_id: target.partner_id } : {}),
    op: op as PartnerOpRequest["op"], new_name: null, model: null, note: null,
  };
  if (op === "rename") {
    if (typeof b.new_name !== "string" || !LAUNCH_NAME_RE.test(b.new_name) || isReservedSender(b.new_name)) return { error: "bad_name" };
    out.new_name = b.new_name;
  } else if (op === "model") {
    const effort = b.effort == null || b.effort === "" ? null : b.effort;
    if (effort !== null && (typeof effort !== "string" || !EFFORT_RE.test(effort))) return { error: "bad_effort" };
    const noModel = b.model == null || b.model === "";
    if (!(noModel && effort !== null) && !isValidModelId(b.model)) return { error: "bad_model" };
    out.model = noModel ? null : b.model as string;
    if (effort !== null) out.effort = effort;
  } else if (op === "handover") {
    if (b.note != null) {
      if (typeof b.note !== "string") return { error: "bad_note" };
      const note = b.note.trim();
      if (note.length > NOTE_MAX) return { error: "bad_note" };
      out.note = note || null;
    }
    if (b.with_handoff === true) out.with_handoff = true;
  }
  return out;
}

const call = rpcCall(fail);
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;

// 下令：一定要本人簽章（沒有就 401，不打資料庫）。成功敲目標電腦的門鈴
export async function requestPartnerOp(deps: LaunchDeps, actor: string, raw: Json, signedUser: string | null): Promise<Reply> {
  if (!signedUser) return fail("unauthorized");
  const req = parsePartnerOp(raw);
  if ("error" in req) return fail(req.error);
  const args = {
    p_actor: actor, p_signed_user: signedUser, p_node: req.node, p_name: req.name, p_op: req.op,
    p_new_name: req.new_name, p_model: req.with_handoff ? "with_handoff" : req.model, p_note: req.note,
    ...(req.partner_id ? { p_partner_id: req.partner_id } : {}),
    ...(req.effort ? { p_effort: req.effort } : {}),
  };
  const r = await call(deps, "asn_relay_partner_op", { ...args, ...clientIdArg(raw.client_id) }, args);
  if (isReply(r)) return r;
  await deps.ring(r.data.bell_topic, {}, { cmd: "partner_op" });
  return { status: 200, body: { id: r.data.id } };
}

// 查進度：ids 最多 20 個
export async function listPartnerOps(deps: LaunchDeps, actor: string, ids: unknown, signedUser: string | null): Promise<Reply> {
  if (!signedUser) return fail("unauthorized");
  const list = Array.isArray(ids) ? ids : typeof ids === "string" ? ids.split(",") : null;
  if (!list || list.length < 1 || list.length > 20 || !list.every((i) => typeof i === "string" && UUID_RE.test(i))) return fail("bad_request");
  const r = await call(deps, "asn_relay_partner_ops", { p_actor: actor, p_signed_user: signedUser, p_ids: list });
  if (isReply(r)) return r;
  return { status: 200, body: r.data };
}

// 回報的結果：只收物件（或空），序列化後最多 4 KB
export function sanitizeResult(v: Json): Json | null | { error: string } {
  if (v == null) return null;
  if (typeof v !== "object" || Array.isArray(v)) return { error: "bad_request" };
  let s: string;
  try {
    s = JSON.stringify(v);
  } catch {
    return { error: "bad_request" };
  }
  return new TextEncoder().encode(s).length > RESULT_MAX_BYTES ? { error: "bad_request" } : v;
}

// 節點金鑰的動作（relay）：
//   partner_op／partner_ops：手機下令與查進度（要本人簽章，資料庫核對擁有關係）
//   partner_archive／partner_usage_since：封存夥伴、重新起算用量（同樣要本人簽章）
//   partner_op_pending／partner_op_result／partner_op_progress：電腦端內建收發室取走自己節點的待辦、回報結果與中途階段（只動得到自己節點的）
export async function handleNodePartnerOpAction(deps: LaunchDeps, me: { id: string }, action: string, params: Json, signedUser: string | null = null): Promise<Reply> {
  if (action === "partner_op") return await requestPartnerOp(deps, me.id, params, signedUser);
  if (action === "partner_archive") return await requestPartnerArchive(deps, me.id, params, signedUser);
  if (action === "partner_usage_since") return await requestPartnerUsageSince(deps, me.id, params, signedUser);
  if (action === "partner_ops") return await listPartnerOps(deps, me.id, params?.ids, signedUser);
  if (action === "partner_op_pending") {
    const r = await call(deps, "asn_relay_partner_op_pending", { p_node: me.id, ...(params?.again === true ? { p_again: true } : {}) }, { p_node: me.id });
    if (isReply(r)) return r;
    return { status: 200, body: { ops: r.data ?? [] } };
  }
  if (action === "partner_op_result") {
    const { id, status, detail, result } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || !["ok", "failed", "unconfirmed"].includes(status)) return fail("bad_request");
    const res = sanitizeResult(result);
    if (res && "error" in res) return fail("bad_request");
    const r = await call(deps, "asn_relay_partner_op_result", {
      p_node: me.id, p_id: id, p_status: status, p_detail: typeof detail === "string" ? detail.slice(0, 500) : null, p_result: res,
    });
    if (isReply(r)) return r;
    return { status: 200, body: { ok: true } };
  }
  if (action === "partner_op_progress") {
    // 中途回報階段（接班換手：請前任寫交接 → 關閉 → 開新視窗）：只收固定格式的階段代號，狀態仍是處理中
    const { id, detail } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || typeof detail !== "string" || !STAGE_RE.test(detail)) return fail("bad_request");
    const r = await call(deps, "asn_relay_partner_op_progress", { p_node: me.id, p_id: id, p_detail: detail });
    if (isReply(r)) return r;
    return { status: 200, body: { ok: true } };
  }
  return { status: 404, body: { error: "not_found" } };
}
export const PARTNER_OP_ACTIONS = new Set(["partner_op", "partner_ops", "partner_archive", "partner_usage_since", "partner_op_pending", "partner_op_result", "partner_op_progress"]);

// ---- 重新起算用量（#2731，見 migrations/20261205163000_usage_since_reset.sql）----
// partner_usage_since：要本人簽章（沒簽章 401、不打資料庫），資料庫核對「呼叫節點與目標節點都是簽章者的」、夥伴在目標節點上、而且有用量資料。
// 只認夥伴 ID（沒有名字退路）：node 與 partner_id 兩個都要有、格式要對；多餘的欄位一律丟掉。不敲門鈴（只是記一個起算點）。
export type PartnerUsageSinceRequest = { node: string; partner_id: string };
export function parsePartnerUsageSince(b: Json): PartnerUsageSinceRequest | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "bad_request" };
  const { node, partner_id } = b;
  if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { error: "bad_request" };
  if (typeof partner_id !== "string" || !PARTNER_ID_RE.test(partner_id)) return { error: "bad_request" };
  return { node, partner_id };
}
export async function requestPartnerUsageSince(deps: LaunchDeps, actor: string, raw: Json, signedUser: string | null): Promise<Reply> {
  if (!signedUser) return fail("unauthorized");
  const req = parsePartnerUsageSince(raw);
  if ("error" in req) return fail(req.error);
  const r = await call(deps, "asn_relay_partner_usage_since", { p_actor: actor, p_signed_user: signedUser, p_node: req.node, p_partner_id: req.partner_id });
  if (isReply(r)) return r;
  return { status: 200, body: { ok: true, since_at: r.data?.since_at ?? null, since_total: r.data?.since_total ?? 0 } };
}

// ---- 封存夥伴（讓那一位從名單消失；記在帳號層，見 migrations/20261023010000_partner_archive.sql）----
// partner_archive：要本人簽章（沒簽章 401、不打資料庫），資料庫核對「呼叫節點與目標節點都是簽章者的」。
// 以夥伴 ID 為鍵；沒有夥伴 ID 的退而用「節點＋名字」。不需要那台電腦在線，也不敲門鈴（只是記一筆旗標）。
export type PartnerArchiveRequest = { node: string; name: string | null; partner_id: string | null; archived: boolean };
export function parsePartnerArchive(b: Json): PartnerArchiveRequest | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "bad_request" };
  const { node, name, partner_id, archived } = b;
  if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { error: "bad_request" };
  if (typeof archived !== "boolean") return { error: "bad_request" };
  const target = parseTarget(name, partner_id);
  if (!target) return { error: "bad_request" };
  return { node, ...target, archived };
}
export async function requestPartnerArchive(deps: LaunchDeps, actor: string, raw: Json, signedUser: string | null): Promise<Reply> {
  if (!signedUser) return fail("unauthorized");
  const req = parsePartnerArchive(raw);
  if ("error" in req) return fail(req.error);
  const r = await call(deps, "asn_relay_partner_archive", {
    p_actor: actor, p_signed_user: signedUser, p_node: req.node, p_name: req.name, p_partner_id: req.partner_id, p_archived: req.archived,
  });
  if (isReply(r)) return r;
  return { status: 200, body: { ok: true, archived: r.data?.archived === true } };
}
