import { rpcCall } from "./rpc_call.ts";
import { UUID_RE } from "./id_format.ts";
import { type Json, type Reply } from "./term_request.ts";

export type PhoneAllowKind =
  | "watch_screen" | "type_text" | "approve_code" | "launch_partner" | "host_confirm"
  | "group_ai_add" | "group_allow_others" | "group_invite_create" | "invitee_can_do";

export const PHONE_ALLOW_KINDS: Readonly<Record<PhoneAllowKind, { level: "B" | "C"; fields: readonly string[] }>> = {
  watch_screen: { level: "C", fields: ["device", "window"] },
  type_text: { level: "B", fields: ["device", "window"] },
  approve_code: { level: "B", fields: ["code_hash"] },
  launch_partner: { level: "B", fields: ["device", "window"] },
  host_confirm: { level: "B", fields: ["confirm", "group"] },
  group_ai_add: { level: "B", fields: ["group", "window"] },
  group_allow_others: { level: "B", fields: ["group", "window"] },
  group_invite_create: { level: "C", fields: ["group", "recent"] },
  invitee_can_do: { level: "B", fields: ["confirm", "group"] },
};

export const PHONE_ALLOW_TTL_SECONDS = 60;
export const PHONE_ALLOW_ACCOUNT_FAIL_MAX = 5;
export const PHONE_ALLOW_ACCOUNT_COOLDOWN_SECONDS = 600;
export const PHONE_ALLOW_BROWSER_FAIL_MAX = 3;
export const PHONE_ALLOW_BROWSER_COOLDOWN_SECONDS = 300;
export const PHONE_ALLOW_PENDING_MAX = 3;
export const PHONE_ALLOW_C_LEVEL_SECONDS = 43200;

export const SIGN_DOMAIN = "asn-web-allow-v1";

export const WEB_ALLOW_WEB_ACTIONS = new Set(["web_allow_create", "web_allow_status", "web_allow_cancel"]);
export const WEB_ALLOW_PHONE_ACTIONS = new Set(["web_allow_list", "web_allow_decide"]);
export const WEB_ALLOW_ACTIONS = new Set([...WEB_ALLOW_WEB_ACTIONS, ...WEB_ALLOW_PHONE_ACTIONS]);

export type WebAllowDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json | null; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>) => Promise<void>;
  onCreated?: (id: string) => void;
  verify?: (pubB64: string, message: string, sigB64: string) => Promise<boolean>;
};

const ERROR_TEXT: Record<string, string> = {
  bad_request: "資料格式不對",
  forbidden: "這個動作不能這樣做",
  not_found: "找不到這筆允許（已處理、已過期或不是你的）",
  cooldown: "太多次沒有被允許，請稍後再試",
  too_many: "同時等待的允許太多了，請先處理或等它過期",
  phone_offline: "手機目前不在線，沒辦法請你允許",
  not_allowed: "這件事還沒有經過手機允許",
};
const STATUS: Record<string, number> = { bad_request: 400, forbidden: 403, not_found: 404, cooldown: 429, too_many: 429, phone_offline: 409, not_allowed: 403, internal: 500 };
const fail = (code: string): Reply => ({ status: STATUS[code] ?? 400, body: { error: code, detail: ERROR_TEXT[code] ?? code } });
const call = rpcCall(fail, true);
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;

const B64URL = /^[A-Za-z0-9_-]+$/;

function fromB64Url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!B64URL.test(s)) return null;
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  try {
    const bin = atob(pad);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export type SignFields = { id: string; user_id: string; web_session_id: string; kind: string; target_hash: string; expires_ms: number };

export function signMessage(f: SignFields, decision: "approve" | "deny"): string {
  return [SIGN_DOMAIN, f.id, f.user_id, f.web_session_id, f.kind, f.target_hash, String(f.expires_ms), decision].join("\n");
}

export async function verifyEd25519(pubB64: string, message: string, sigB64: string): Promise<boolean> {
  const pub = fromB64Url(pubB64);
  const sig = fromB64Url(sigB64);
  if (!pub || !sig || pub.length !== 32 || sig.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

export type WebAllowWebCtx = { user: string; sessionId: string };

export async function handleWebAllowWeb(deps: WebAllowDeps, ctx: WebAllowWebCtx, action: string, params: Json): Promise<Reply> {
  if (action === "web_allow_create") {
    const kind = params?.kind;
    if (typeof kind !== "string" || !Object.hasOwn(PHONE_ALLOW_KINDS, kind)) return fail("bad_request");
    const r = await call(deps, "asn_relay_web_allow_create", { p_user: ctx.user, p_session: ctx.sessionId, p_kind: kind, p_target: params.target ?? null });
    if (isReply(r)) return r;
    const phones: { bell_topic?: unknown }[] = Array.isArray(r.data.phones) ? r.data.phones : [];
    for (const p of phones) if (typeof p?.bell_topic === "string") await deps.ring(p.bell_topic, { kind: "web_allow" });
    if (phones.length > 0 && typeof r.data.id === "string") deps.onCreated?.(r.data.id);
    return { status: 200, body: { id: r.data.id, status: r.data.status, expires_at: r.data.expires_at ?? null } };
  }
  if (action === "web_allow_status" || action === "web_allow_cancel") {
    const id = params?.id;
    if (typeof id !== "string" || !UUID_RE.test(id)) return fail("bad_request");
    const fn = action === "web_allow_status" ? "asn_relay_web_allow_status" : "asn_relay_web_allow_cancel";
    const r = await call(deps, fn, { p_user: ctx.user, p_session: ctx.sessionId, p_id: id });
    if (isReply(r)) return r;
    if (action === "web_allow_cancel") {
      for (const p of Array.isArray(r.data.phones) ? r.data.phones : []) if (typeof p?.bell_topic === "string") await deps.ring(p.bell_topic, { kind: "web_allow" });
      return { status: 200, body: { ok: true } };
    }
    return { status: 200, body: { id: r.data.id, status: r.data.status, kind: r.data.kind, expires_at: r.data.expires_at } };
  }
  return { status: 404, body: { error: "not_found" } };
}

export async function handleWebAllowPhone(deps: WebAllowDeps, me: { id: string }, signedUser: string | null, action: string, params: Json): Promise<Reply> {
  if (!signedUser) return fail("forbidden");
  if (action === "web_allow_list") {
    const r = await call(deps, "asn_relay_web_allow_list", { p_user: signedUser, p_actor: me.id });
    return isReply(r) ? r : { status: 200, body: { allows: Array.isArray(r.data.allows) ? r.data.allows : [] } };
  }
  if (action === "web_allow_decide") {
    const { id, decision, signature } = params ?? {};
    if (typeof id !== "string" || !UUID_RE.test(id) || (decision !== "approve" && decision !== "deny") || typeof signature !== "string") return fail("bad_request");
    const f = await call(deps, "asn_relay_web_allow_sign_fields", { p_user: signedUser, p_actor: me.id, p_id: id });
    if (isReply(f)) return f;
    const fields = f.data as SignFields & { sign_pub: string };
    const verify = deps.verify ?? verifyEd25519;
    if (!(await verify(fields.sign_pub, signMessage(fields, decision), signature))) return fail("forbidden");
    const r = await call(deps, "asn_relay_web_allow_decide", { p_user: signedUser, p_actor: me.id, p_id: id, p_decision: decision, p_sign_pub: fields.sign_pub, p_signature: signature });
    if (isReply(r)) return r;
    for (const p of Array.isArray(r.data.phones) ? r.data.phones : []) if (typeof p?.bell_topic === "string") await deps.ring(p.bell_topic, { kind: "web_allow" });
    return { status: 200, body: { ok: true, status: r.data.status } };
  }
  return { status: 404, body: { error: "not_found" } };
}
