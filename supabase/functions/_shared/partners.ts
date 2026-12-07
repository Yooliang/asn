// 夥伴 ID（#109、#2479）：夥伴編號由電腦發，ASN 內建橋回報視窗名單時帶上，後端照收照存、不替電腦認人。
// 動作 partner_sync：節點取自金鑰（me.id），body 不收節點。規則在資料庫函式 asn_relay_partner_sync：
//   帶 partner_id 的就是那一位（沒人用過就建；指定接班併掉的回應帶 replaced；屬於別台的列在 refused）；
//   沒帶的照對話編號認、認不到才由後台發；兩樣都沒帶的略過。名字不拿來認人。
// 這個檔案做：格式整理（先擋掉、少打一次資料庫）與錯誤對應；SQL 本身另有 tests/ 底下的實跑測試。
import type { AuthUser } from "./account.ts";
import { signedUserId } from "./owner_sign.ts";

import { PARTNER_NAME_MAX } from "./partner_name.ts";
import { isReservedSender } from "./reserved_sender.ts";
import { parsePartnerUsage, type PartnerUsageRow } from "./partner_usage.ts";
export type RpcFn = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export const SESSION_RE = /^[A-Za-z0-9_-]{8,80}$/;
export const ENGINE_RE = /^[a-z][a-z0-9_-]{0,19}$/;
export const MODEL_MAX = 60;
export const WINDOWS_MAX = 100;

export interface PartnerWindow {
  name: string;
  session_id: string | null;
  engine: string | null;
  model: string | null;
  /** 電腦發的夥伴編號（沒帶就沒有這個鍵；帶了但格式不對的整列丟掉，不會走到這裡；屬不屬於呼叫節點由資料庫判斷） */
  partner_id?: string;
}

/** 被丟掉的名字最多回幾筆、每筆最多幾字（與資料庫 asn_relay_partner_sync_core 的 dropped 相同） */
export const DROPPED_MAX = 20;
export const DROPPED_NAME_MAX = 80;

/**
 * 整理橋送來的名單（#2505）：名單本身不是陣列或超過 100 筆＝整份拒絕（回 null）；
 * 某一筆的名字不合規則（不是物件、名字不是字串、長度不在 1～60、含控制字元）＝只丟那一筆、其餘照收，被丟的原始名字記在 dropped（截 80 字、不是字串＝空字串）。
 * 被丟的那一筆若帶合規的對話編號（session_id），記在 released：資料庫要讓正在用這個對話編號的夥伴先讓出現名，
 * 同名的新視窗才不會被當成「同名＝同一位」接走它的編號（#2507 二審）。不帶或格式不對＝不記。
 * 帶了 partner_id 但格式不對（不是 p_ 加 20 個小寫十六進位字元，型別不對也算）：這一列整列丟掉、記在 dropped，不當成沒帶；
 * 不記 released（那一列的名字與對話沒有問題）。沒帶（沒有、null、空字串）才是沒帶。
 * session／引擎／模型格式不對只當沒帶。保留的寄件名不收但不算 dropped（既有行為）
 * 選填 usage（#2708 用量列，整理規則見 partner_usage.ts）：有好列才多一個 usage 鍵；沒帶、格式不對、全是壞列＝沒有這個鍵（與以前的回傳完全相同）
 */
export function parsePartnerSync(b: unknown, nodeId: string | null = null): { windows: PartnerWindow[]; dropped: string[]; released: string[]; usage?: PartnerUsageRow[] } | null {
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
  for (const w of ws) {
    if (!w || typeof w !== "object" || Array.isArray(w)) { drop(null); continue; }
    const o = w as Record<string, unknown>;
    if (typeof o.name !== "string") { drop(o.name, o); continue; }
    const len = Array.from(o.name).length;
    if (len < 1 || len > PARTNER_NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(o.name)) { drop(o.name, o); continue; }
    if (isReservedSender(o.name, nodeId)) continue; // 寄件名保留字檢查（見 reserved_sender.ts）：保留的名字不收，其他視窗照常
    // 帶了 partner_id 但格式不對（大寫、型別錯…）＝這一列的編號壞了，不當成沒帶（沒帶會退回用對話編號認人）：整列丟掉、記在 dropped（日誌看得到）。
    // 不記 released（這一列的名字與對話都沒問題，不該讓別位讓出名字）
    const pid = optionalPartnerId(o.partner_id);
    if (pid === false) { drop(o.name); continue; }
    const model = typeof o.model === "string" ? o.model.trim().slice(0, MODEL_MAX) : "";
    out.push({
      name: o.name,
      session_id: typeof o.session_id === "string" && SESSION_RE.test(o.session_id) ? o.session_id : null,
      engine: typeof o.engine === "string" && ENGINE_RE.test(o.engine) ? o.engine : null,
      model: model === "" ? null : model,
      ...(pid ? { partner_id: pid } : {}),
    });
  }
  // 收下的條目裡也有的對話編號以收下的為準，不讓出
  const kept = new Set(out.map((w) => w.session_id));
  const usage = parsePartnerUsage((b as Record<string, unknown>).usage);
  return { windows: out, dropped, released: [...released].filter((s) => !kept.has(s)), ...(usage ? { usage } : {}) };
}

/** 資料庫回的 dropped（字串陣列）整理：非字串略過、最多 20 筆、每筆 80 字；沒有或格式不對＝空 */
function dbDropped(data: unknown): string[] {
  const l = (data as { dropped?: unknown } | null)?.dropped;
  if (!Array.isArray(l)) return [];
  return l.filter((d): d is string => typeof d === "string").slice(0, DROPPED_MAX).map((d) => [...d].slice(0, DROPPED_NAME_MAX).join(""));
}

/** 資料庫回的 refused（不收的夥伴編號）整理：只留格式對的 */
function dbRefused(data: unknown): string[] {
  const l = (data as { refused?: unknown } | null)?.refused;
  if (!Array.isArray(l)) return [];
  return l.filter((r): r is string => typeof r === "string" && PARTNER_ID_RE.test(r)).slice(0, WINDOWS_MAX);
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
  const refused = dbRefused(d);
  // #2708 用量列：主函式成功之後才附帶寫入。用量是附帶資料，後台沒有這支函式、回錯、丟例外都只記警告，不影響夥伴同步的回應
  if (parsed.usage) await putUsageBestEffort(deps.rpc, me.id, parsed.usage);
  return { status: 200, body: { ok: true, partners, ...(dropped.length ? { dropped } : {}), ...(refused.length ? { refused } : {}) } };
}

export const CLAIM_KEY_RE = /^[0-9a-f]{32}$/;

/**
 * 要號（#2903）：電腦端認不出視窗是哪一位時，向後台要一個新夥伴編號。節點取自金鑰（me.id），body 不收節點。
 * body：{ claim_key（32 個小寫十六進位字元，電腦端自己產、先存檔再送）, engine?, model? }。同一把鍵重送回同一個編號。
 * 回 { ok, partner_id, existing }；鍵格式不對 400；資料庫還沒套用函式 404（不連坐其他夥伴動作，由電腦端自己決定怎麼處理）。
 */
export async function handlePartnerClaim(
  deps: { rpc: RpcFn },
  me: { id: string },
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { status: 400, body: { error: "bad_request" } };
  const b = body as Record<string, unknown>;
  if (typeof b.claim_key !== "string" || !CLAIM_KEY_RE.test(b.claim_key)) return { status: 400, body: { error: "bad_request" } };
  const engine = typeof b.engine === "string" && ENGINE_RE.test(b.engine) ? b.engine : null;
  const model = typeof b.model === "string" && b.model.length <= MODEL_MAX ? b.model : null;
  const { data, error } = await deps.rpc("asn_relay_partner_claim", { p_node: me.id, p_claim_key: b.claim_key, p_engine: engine, p_model: model });
  if (error) {
    if (rpcMissing(error)) return { status: 404, body: { error: "not_found" } };
    console.error(error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = data as { error?: string; partner_id?: unknown; existing?: unknown } | null;
  if (d?.error === "not_found") return { status: 404, body: { error: "not_found" } };
  if (d?.error) return { status: 400, body: { error: d.error } };
  if (typeof d?.partner_id !== "string") { console.error("partner_claim: 回應沒有 partner_id"); return { status: 500, body: { error: "internal" } }; }
  return { status: 200, body: { ok: true, partner_id: d.partner_id, existing: d.existing === true } };
}

/** 附帶寫入用量：任何失敗只記警告（不帶用量內容），絕不丟例外 */
async function putUsageBestEffort(rpc: RpcFn, node: string, rows: PartnerUsageRow[]): Promise<void> {
  try {
    const { data, error } = await rpc("asn_relay_partner_usage_put", { p_node: node, p_rows: rows });
    if (error) {
      console.warn("夥伴用量寫入失敗（不影響夥伴同步）", rpcMissing(error) ? "後台還沒有這支函式" : error);
      return;
    }
    const d = data as { error?: unknown; dropped?: unknown; dropped_reasons?: unknown } | null;
    if (d?.error) console.warn("夥伴用量被後台拒收（不影響夥伴同步）", d.error);
    else if (d?.dropped) console.warn("夥伴用量有幾列被後台丟掉", d.dropped, d.dropped_reasons);
  } catch (e) {
    console.warn("夥伴用量寫入發生例外（不影響夥伴同步）", e);
  }
}

// ---- 第二期（#153）：指定接班、列出可被接班的夥伴。兩個動作都要本人簽章（x-asn-user）：節點金鑰 AI 視窗也拿得到，
// 但登入憑證只在 ASN 的 Rust 端，所以 AI 沒辦法替人把夥伴 ID 搬來搬去，也讀不到夥伴清單。
export const PARTNER_ID_RE = /^p_[0-9a-f]{20}$/;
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
  if (len < 1 || len > PARTNER_NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(o.name)) return null;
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
