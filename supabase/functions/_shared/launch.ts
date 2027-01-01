// 遠端開 Claude 視窗（#64，規劃見 docs/relay/LAUNCHER.md）共用邏輯：relay（節點金鑰）與帳號擁有者登入的路徑共用。
// 最後一道關在資料庫函式 asn_relay_launch（見 supabase/migrations/；owner 限定、名稱、profile、cwd 白名單、重名、每小時上限）；
// 這裡負責：輸入整理與第一層格式檢查、節點動作的分派、錯誤碼對應。機器橋執行前還會再驗一次（app/src-tauri/src/bridge/launcher.rs）。

// deno-lint-ignore no-explicit-any
type Json = any;

// 視窗名：英數、連字號、中文，1～PARTNER_NAME_MAX 字，不能以連字號開頭（不然會被 claude 當成命令列旗標）。跟 SQL、機器橋同一條規則
import { isReservedSender } from "./reserved_sender.ts";
import { isValidModelId } from "./model_id.ts";
import { PARTNER_ID_RE, PARTNER_NAME_MAX } from "./partner_name.ts";
import type { LinkRef } from "./link_push.ts";
import { rpcCall } from "./rpc_call.ts";
import { NODE_ID_RE, UUID_RE } from "./id_format.ts";
import { type dbDropped, reasonCounts } from "./read_sync.ts";
import { clientIdArg } from "./send_client_id.ts";
export const LAUNCH_NAME_RE = new RegExp(`^[A-Za-z0-9一-鿿][A-Za-z0-9一-鿿-]{0,${PARTNER_NAME_MAX - 1}}$`);
export const FIRST_MESSAGE_MAX = 4000;
export { NODE_ID_RE };

export type LaunchDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>, ref?: LinkRef) => Promise<void>;
};
export type Reply = { status: number; body: Json };

const ERROR_TEXT: Record<string, string> = {
  forbidden: "只有使用者本人能開新視窗",
  not_found: "找不到這台電腦（或這筆紀錄）",
  no_launcher: "這台電腦還沒設定 launcher.json（或機器橋沒在跑）",
  bad_name: `視窗名只能用英數、連字號、中文，1～${PARTNER_NAME_MAX} 字，不能以連字號開頭`,
  bad_profile: "這台電腦沒有這個啟動設定",
  bad_cwd: "工作資料夾不在這台電腦允許的清單裡",
  bad_first_message: `第一句話最多 ${FIRST_MESSAGE_MAX} 字`,
  bad_pi_model: "經 pi 的提供者和模型要一起選，而且格式要對",
  bad_model: "型號格式不對（或不能和 pi 的提供者、模型一起指定）",
  model_unsupported: "那台電腦的 ASN 版本還不支援指定型號，請先更新",
  name_taken: "這台電腦已經有同名的視窗（或剛開過），換個名字",
  rate_limited: "這台電腦這個小時開太多視窗了，稍後再試",
  bad_request: "資料格式不對",
  internal: "伺服器發生錯誤",
};
export const launchErrorText = (code: string) => ERROR_TEXT[code] ?? "操作失敗";
const STATUS: Record<string, number> = { forbidden: 403, not_found: 404, no_launcher: 409, name_taken: 409, rate_limited: 429, internal: 500 };
export const fail = (code: string): Reply => ({ status: STATUS[code] ?? 400, body: { error: code, detail: launchErrorText(code) } });

export type LaunchRequest = { node: string; profile: string; name: string; cwd: string; first_message: string | null; pi_provider: string | null; pi_model: string | null; model: string | null };

// 第一層格式檢查（不查資料庫）；通過回整理好的請求，不通過回錯誤碼
export function parseLaunch(b: Json): LaunchRequest | { error: string } {
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "bad_request" };
  const { node, profile, name, cwd } = b;
  if (typeof node !== "string" || !NODE_ID_RE.test(node)) return { error: "bad_request" };
  if (typeof profile !== "string" || profile.length < 1 || profile.length > 40) return { error: "bad_profile" };
  if (typeof name !== "string" || !LAUNCH_NAME_RE.test(name) || isReservedSender(name)) return { error: "bad_name" }; // 寄件名保留字檢查（見 reserved_sender.ts）
  if (typeof cwd !== "string" || cwd.length < 1 || cwd.length > 260) return { error: "bad_cwd" };
  let first: string | null = null;
  if (b.first_message != null) {
    if (typeof b.first_message !== "string") return { error: "bad_first_message" };
    first = b.first_message.trim() || null;
    if (first && first.length > FIRST_MESSAGE_MAX) return { error: "bad_first_message" };
  }
  // 指定型號（#2353）：選填，統一規則；與 pi 的提供者、模型不並存
  const model = b.model ?? null;
  if (model !== null && (!isValidModelId(model) || b.pi_provider != null || b.pi_model != null)) return { error: "bad_model" };
  // 經 pi 的提供者與模型（0.2 D2）：選填；兩個都給或都不給，各自走統一規則
  const pp = b.pi_provider ?? null, pm = b.pi_model ?? null;
  if ((pp === null) !== (pm === null)) return { error: "bad_pi_model" };
  if (pp !== null && (!isValidModelId(pp) || !isValidModelId(pm))) return { error: "bad_pi_model" };
  return { node, profile, name, cwd, first_message: first, pi_provider: pp, pi_model: pm, model };
}

const call = rpcCall(fail);
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;

// 下令開視窗（actor 是 owner 節點；不是的話 SQL 回 forbidden）。成功就敲那台機器的門鈴
// signedUser：本人簽章驗過的使用者 id（手機與用登入建立的電腦節點是 member 不是 owner，靠簽章證明「這個節點是這個人的」才准下令；
// 資料庫再核對一次擁有關係）。沒有簽章就不帶 p_signed_user，行為與以前完全相同（只有 role=owner 的節點准）
export async function requestLaunch(deps: LaunchDeps, actor: string, raw: Json, signedUser: string | null = null): Promise<Reply> {
  const req = parseLaunch(raw);
  if ("error" in req) return fail(req.error);
  const args = {
    p_actor: actor, p_node: req.node, p_profile: req.profile, p_name: req.name, p_cwd: req.cwd, p_first: req.first_message,
    p_signed_user: signedUser, p_pi_provider: req.pi_provider, p_pi_model: req.pi_model, p_model: req.model,
  };
  const r = await call(deps, "asn_relay_launch", { ...args, ...clientIdArg(raw.client_id) }, args);
  if (isReply(r)) return r;
  await deps.ring(r.data.bell_topic, {}, { cmd: "launch" });
  const pid = validLaunchPartnerId(r.data.partner_id);
  return { status: 200, body: pid ? { id: r.data.id, partner_id: pid } : { id: r.data.id } };
}

// 預留的夥伴編號：格式合格才轉出
const validCancel = (c: unknown): boolean => isRec(c) && typeof c.id === "string" && UUID_RE.test(c.id);
const validLaunchPartnerId = (v: unknown): string | null => (typeof v === "string" && PARTNER_ID_RE.test(v) ? v : null);
// 取件清單：每筆的 partner_id 格式不合就丟掉那個欄位，其餘原樣；舊電腦忽略多出來的欄位
function cleanPending(list: Json): Json {
  const one = (l: Json): Json => {
    if (typeof l !== "object" || l === null || !("partner_id" in l)) return l;
    const { partner_id, ...rest } = l;
    const pid = validLaunchPartnerId(partner_id);
    return pid ? { ...rest, partner_id: pid } : rest;
  };
  return typeof list === "object" && list !== null && "map" in list ? (list as Json[]).map(one) : list;
}

// 各機器的啟動設定與最近紀錄（owner 限定）；ids 給了就只回那幾筆（查進度）
export async function listLaunchers(deps: LaunchDeps, actor: string, ids?: unknown, signedUser: string | null = null): Promise<Reply> {
  let p_ids: string[] | null = null;
  if (ids != null) {
    const list = Array.isArray(ids) ? ids : String(ids).split(",");
    if (list.length > 20 || !list.every((i) => typeof i === "string" && UUID_RE.test(i))) return fail("bad_request");
    p_ids = list as string[];
  }
  const r = await call(deps, "asn_relay_launchers", { p_actor: actor, p_ids, ...(signedUser ? { p_signed_user: signedUser } : {}) });
  if (isReply(r)) return r;
  return { status: 200, body: r.data };
}

export const PI_MODELS_MAX = 200;
type PiModel = { provider: string; model: string; thinking?: boolean };
export function sanitizePiModels(v: unknown): PiModel[] | null {
  if (!Array.isArray(v)) return null;
  const out: PiModel[] = [];
  for (const e of v) {
    if (out.length >= PI_MODELS_MAX) break;
    const provider = (e as Json)?.provider, model = (e as Json)?.model, thinking = (e as Json)?.thinking;
    if (typeof provider === "string" && typeof model === "string" && isValidModelId(provider) && isValidModelId(model)) out.push({ provider, model, ...(typeof thinking === "boolean" ? { thinking } : {}) });
  }
  return out;
}

// 各家 CLI 的型號清單（#2353）：[{ vendor, status, stale?, code?, age_s?, models: [{ id, name }] }]。
// 每一層各自驗證，不假設上一層驗過：不合格的整家（或那一筆）丟掉，其餘照存，不整份拒收；不收原因的原文（reason）。
// SQL 端另有一份同規則的函式（relay.sanitize_launcher_models），兩邊由 tests 讀同一份向量守門。
export const MODELS_MAX_VENDORS = 8;
export const MODELS_MAX_PER_VENDOR = 200;
export const MODELS_MAX_BYTES = 24000; // 緊湊 JSON；SQL 最後一道 32000（jsonb::text 帶空格會大一些）
export const MODEL_NAME_MAX = 80;
const VENDOR_RE = /^[a-z][a-z0-9-]{0,19}$/;
const MODEL_STATUS = new Set(["ok", "unavailable", "error", "pending"]);
const MODEL_CODE = new Set(["ok", "not_installed", "not_logged_in", "timeout", "too_large", "parse_failed", "spawn_failed", "unsupported"]);
const AGE_S_MAX = 31536000;
// 控制字元、格式字元、孤立代理碼（JS 字串可能帶著；送進資料庫時 jsonb 會拒收）。SQL 端的 Cf 區間由 supabase/gen-sql/gen-cf-ranges.mjs 產生
const UNSAFE_NAME_RE = /[\p{Cc}\p{Cf}\p{Cs}]/u;
const isRec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

export const EFFORT_LEVELS_MAX = 12;
const EFFORT_RE = /^[a-z]{1,16}$/;
function keptEfforts(v: unknown, models: { id: string }[]): Record<string, string[]> | null {
  if (!isRec(v)) return null;
  const kept = models.flatMap(({ id }) => {
    const levels = Object.hasOwn(v, id) && Array.isArray(v[id]) ? (v[id] as unknown[]).filter((l): l is string => typeof l === "string" && EFFORT_RE.test(l)).slice(0, EFFORT_LEVELS_MAX) : [];
    return levels.length ? [[id, levels] as const] : [];
  });
  return kept.length ? Object.fromEntries(kept) : null;
}

function sanitizeVendor(e: unknown): Json | null {
  if (!isRec(e)) return null;
  const { vendor, status, stale, code, age_s, partial, models } = e;
  if (typeof vendor !== "string" || !VENDOR_RE.test(vendor)) return null;
  if (typeof status !== "string" || !MODEL_STATUS.has(status)) return null;
  if (stale != null && typeof stale !== "boolean") return null;
  if (code != null && !(typeof code === "string" && MODEL_CODE.has(code))) return null;
  if (age_s != null && !(Number.isInteger(age_s) && (age_s as number) >= 0 && (age_s as number) <= AGE_S_MAX)) return null;
  if (partial != null && typeof partial !== "boolean") return null;
  if (models != null && !Array.isArray(models)) return null;
  const list: { id: string; name: string }[] = [];
  for (const m of (models ?? []) as unknown[]) {
    if (list.length >= MODELS_MAX_PER_VENDOR) break;
    if (!isRec(m) || !isValidModelId(m.id) || typeof m.name !== "string") continue;
    const n = [...m.name].length;
    if (n < 1 || n > MODEL_NAME_MAX || UNSAFE_NAME_RE.test(m.name)) continue;
    list.push({ id: m.id, name: m.name });
  }
  const o: Json = { vendor, status };
  if (stale != null) o.stale = stale;
  if (code != null) o.code = code;
  if (age_s != null) o.age_s = age_s;
  if (partial === true) o.partial = true;
  const efforts = keptEfforts(e.efforts, list);
  if (efforts) o.efforts = efforts;
  o.models = list;
  return o;
}

// 不是陣列回 null（不存）；是陣列就回整理後的陣列（可能是空的：代表「這台有回報，但沒有可用的」）
export function sanitizeModels(v: unknown): Json[] | null {
  if (!Array.isArray(v)) return null;
  const out: Json[] = [];
  const seen = new Set<string>();
  for (const e of v) {
    if (out.length >= MODELS_MAX_VENDORS) break;
    const o = sanitizeVendor(e);
    if (!o || seen.has(o.vendor)) continue; // 同一家重複：留先出現（且合格）的那筆
    seen.add(o.vendor);
    out.push(o);
  }
  return out;
}

// profile 的 engine（#2381）：Rust 實際送 claude／acp／pi，自訂 profile 可能是 codex，asn終端項目帶工具名 agy／grok；
// 所以用字元集而不是列舉，列舉會把將來新的引擎無聲丟掉
export const ENGINE_RE = /^[a-z0-9][a-z0-9._-]{0,29}$/;

const LAUNCH_MODES = new Set(["term", "background", "window"]);

// 啟動設定摘要的上限，與資料庫 asn_relay_set_launcher 相同（超過任一項，資料庫整份不寫）。長度一律算字元（碼點），位元組算 jsonb::text。
// #2506：這裡先把超過的、收不下的那一筆丟掉，其餘照存；資料庫的檢查留作最後一道
export const LAUNCHER_PROFILES_MAX = 20;
export const LAUNCHER_CWDS_MAX = 50;
export const LAUNCHER_ID_CHARS = 40;
export const LAUNCHER_LABEL_CHARS = 60;
export const LAUNCHER_CWD_CHARS = 260;
export const LAUNCHER_BYTES_MAX = 16000; // 不含 pi_models、models
export const LAUNCHER_REASONS_MAX = 100; // 回應裡最多列幾個原因代碼（筆數照實）
// 資料庫的 jsonb 收不下：NUL 與落單的代理碼
const UNSTORABLE_RE = /[\0\p{Cs}]/u;
const charCount = (s: string) => [...s].length;

// Postgres jsonb::text 的位元組數：冒號與逗號後面各多一個空格，字串跳脫與 JSON.stringify 相同
export function jsonbTextBytes(v: unknown): number {
  if (Array.isArray(v)) return 2 + v.reduce((n: number, x) => n + jsonbTextBytes(x), 0) + 2 * Math.max(0, v.length - 1);
  if (isRec(v)) {
    const e = Object.entries(v);
    return 2 + e.reduce((n, [k, x]) => n + jsonbTextBytes(k) + 2 + jsonbTextBytes(x), 0) + 2 * Math.max(0, e.length - 1);
  }
  return new TextEncoder().encode(JSON.stringify(v)).length;
}

// 超過筆數：ASN 自己附加的終端項目（mode=term，排在最後）保住名額，先丟後面的使用者項目；順序不變
function capProfiles(list: Json[], dropped: string[]): Json[] {
  if (list.length <= LAUNCHER_PROFILES_MAX) return list;
  let room = Math.max(0, LAUNCHER_PROFILES_MAX - list.filter((p) => p.mode === "term").length);
  const kept = list.filter((p) => p.mode === "term" || room-- > 0).slice(0, LAUNCHER_PROFILES_MAX);
  for (let i = kept.length; i < list.length; i++) dropped.push("too_many_profiles");
  return kept;
}

const VENDOR_ID_RE = /^[a-z]{1,16}$/;
const LAUNCH_VENDORS_MAX = 12;
const LOGIN_STATES = new Set(["in", "out", "unknown"]);

export function sanitizeLauncher(l: Json, dropped: string[] = []): Json | null | { error: string } {
  if (l === null) return null;
  if (!l || typeof l !== "object" || Array.isArray(l) || !Array.isArray(l.profiles) || !Array.isArray(l.cwd_allow)) return { error: "bad_request" };
  // mode＝這個項目怎麼開（term＝asn終端、background＝背景、window＝視窗）：畫面靠它分辨 asn終端的虛擬項目；不認得的值不收
  const profiles: Json[] = [];
  for (const p of l.profiles as Json[]) {
    if (!isRec(p)) { dropped.push("profile_not_object"); continue; }
    const id = p.id;
    if (typeof id !== "string" || id.length < 1 || charCount(id) > LAUNCHER_ID_CHARS || UNSTORABLE_RE.test(id)) { dropped.push("bad_profile_id"); continue; }
    // 顯示名只截短、拿掉收不下的字元，不丟整筆
    const o: Json = { id, label: typeof p.label === "string" ? [...p.label].filter((c) => !UNSTORABLE_RE.test(c)).slice(0, LAUNCHER_LABEL_CHARS).join("") : null };
    if (typeof p.engine === "string" && ENGINE_RE.test(p.engine)) o.engine = p.engine;
    if (typeof p.mode === "string" && LAUNCH_MODES.has(p.mode)) o.mode = p.mode;
    if (typeof p.login === "string" && LOGIN_STATES.has(p.login)) o.login = p.login;
    profiles.push(o);
  }
  const cwds: string[] = [];
  for (const c of l.cwd_allow as unknown[]) {
    if (typeof c !== "string" || c.length < 1 || UNSTORABLE_RE.test(c)) dropped.push("bad_cwd");
    else if (charCount(c) > LAUNCHER_CWD_CHARS) dropped.push("cwd_too_long");
    else if (cwds.length >= LAUNCHER_CWDS_MAX) dropped.push("too_many_cwds");
    else cwds.push(c);
  }
  const out: Json = { profiles: capProfiles(profiles, dropped), cwd_allow: cwds };
  if (Number.isInteger(l.max_per_hour)) out.max_per_hour = l.max_per_hour;
  if (typeof l.launch_model === "boolean") out.launch_model = l.launch_model;
  if (Array.isArray(l.launch_model_vendors)) out.launch_model_vendors = (l.launch_model_vendors as unknown[]).filter((v) => typeof v === "string" && VENDOR_ID_RE.test(v)).slice(0, LAUNCH_VENDORS_MAX);
  while (out.cwd_allow.length && jsonbTextBytes(out) > LAUNCHER_BYTES_MAX) {
    out.cwd_allow.pop();
    dropped.push("too_big");
  }
  const pi =sanitizePiModels(l.pi_models);
  if (pi && pi.length) out.pi_models = pi;
  const models = sanitizeModels(l.models);
  if (models) {
    const bytes = new TextEncoder().encode(JSON.stringify(models)).length;
    if (bytes > MODELS_MAX_BYTES) console.warn("launcher.models 超過上限，只丟 models，launcher 其餘照存", bytes, MODELS_MAX_BYTES);
    else out.models = models;
  }
  return out;
}

export async function applyLauncher(rpc: LaunchDeps["rpc"], node: string, raw: Json, onChanged: () => void = () => {}): Promise<Record<string, unknown> | null> {
  const reasons: string[] = [];
  const l = sanitizeLauncher(raw, reasons);
  if (l && "error" in l) return null;
  const extra: Record<string, unknown> = {};
  if (reasons.length) {
    console.warn("launcher_dropped", node, { dropped_total: reasons.length, reasons: reasonCounts(reasons) });
    extra.launcher_dropped = { count: reasons.length, reasons: reasons.slice(0, LAUNCHER_REASONS_MAX) } satisfies ReturnType<typeof dbDropped>;
  }
  const { data, error } = await rpc("asn_relay_set_launcher", { p_node: node, p_launcher: l });
  if (error) {
    console.error("set_launcher", node, error);
    extra.launcher_error = "internal";
  } else if (data?.error) {
    console.warn("set_launcher", node, data.error);
    extra.launcher_error = String(data.error);
  } else if (data?.changed === true) onChanged();
  return extra;
}

// 節點金鑰的動作（relay）：
//   launch／launchers：只有 owner 節點（SQL 判斷）
//   launch_pending／launch_result：機器橋取走自己的待辦、回報結果（只動得到自己節點的）
export async function handleNodeLaunchAction(deps: LaunchDeps, me: { id: string }, action: string, params: Json, signedUser: string | null = null): Promise<Reply> {
  if (action === "launch") return await requestLaunch(deps, me.id, params, signedUser);
  if (action === "launchers") return await listLaunchers(deps, me.id, params?.ids, signedUser);
  if (action === "launch_pending") {
    const r = await call(deps, "asn_relay_launch_pending", { p_node: me.id, ...(params?.again === true ? { p_again: true } : {}) }, { p_node: me.id });
    if (isReply(r)) return r;
    const c = await deps.rpc("asn_relay_launch_cancels_pending", { p_node: me.id });
    if (c.error) console.warn("launch_cancels_pending", me.id, c.error);
    const cancels = Array.isArray(c.data) ? c.data.filter(validCancel) : [];
    return { status: 200, body: cancels.length ? { launches: cleanPending(r.data ?? []), cancels } : { launches: cleanPending(r.data ?? []) } };
  }
  if (action === "launch_cancel") {
    const id = params?.id;
    if (typeof id !== "string" || !UUID_RE.test(id)) return fail("bad_request");
    const r = await call(deps, "asn_relay_launch_cancel", { p_actor: me.id, p_id: id, ...(signedUser ? { p_signed_user: signedUser } : {}) });
    if (isReply(r)) return r;
    const { bell_topic, ...body } = r.data;
    if (typeof bell_topic === "string" && body.cancel_status === "pending") await deps.ring(bell_topic, {}, { cmd: "launch" });
    return { status: 200, body };
  }
  if (action === "launch_cancel_result") {
    const { id, outcome, detail } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || !["closed", "gone", "refused"].includes(outcome)) return fail("bad_request");
    const r = await call(deps, "asn_relay_launch_cancel_result", { p_node: me.id, p_id: id, p_outcome: outcome, p_detail: typeof detail === "string" ? detail.slice(0, 500) : null });
    if (isReply(r)) return r;
    return { status: 200, body: { ok: true } };
  }
  if (action === "launch_result") {
    const { id, status, detail, model_used, stuck_code } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || !["ok", "failed", "unconfirmed"].includes(status)) return fail("bad_request");
    // 實際採用的型號：格式合格才轉送（5 參數版）；舊電腦不送或不合格，照舊呼叫 4 參數版，結果照收
    const r = await call(deps, "asn_relay_launch_result", {
      p_node: me.id, p_id: id, p_status: status, p_detail: typeof detail === "string" ? detail.slice(0, 500) : null,
      ...resultExtras(model_used, stuck_code),
    });
    if (isReply(r)) return r;
    return { status: 200, body: { ok: true } };
  }
  return { status: 404, body: { error: "not_found" } };
}
export const STUCK_CODE_RE = /^[a-z][a-z0-9_]{0,31}$/;
function resultExtras(model_used: unknown, stuck_code: unknown): Record<string, unknown> {
  const model = isValidModelId(model_used) ? model_used : null;
  if (typeof stuck_code === "string" && STUCK_CODE_RE.test(stuck_code)) return { p_model_used: model, p_stuck_code: stuck_code };
  return model === null ? {} : { p_model_used: model };
}
export const LAUNCH_ACTIONS = new Set(["launch", "launchers", "launch_pending", "launch_result", "launch_cancel", "launch_cancel_result"]);
