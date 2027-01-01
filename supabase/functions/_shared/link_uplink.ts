import { json } from "./http_json.ts";
import { canResend } from "./action_retry.ts";
import { ENTRY_HOST_HEADER } from "./attachment_url.ts";
import { bodyHash } from "./link_internal.ts";
import { SIGN_HEADER } from "./owner_sign.ts";
import { WEB_HEADER } from "./web_session.ts";

export const LINK_UPLINK_SECRET_ENV = "ASN_LINK_UPLINK_SECRET";
export const LINK_UPLINK_HEADER = "x-asn-link-uplink";
export const LINK_UPLINK_SCOPE = "link-uplink";
export const LINK_UPLINK_MAX_TTL = 60;
export const LINK_UPLINK_IAT_SKEW = 60;
export const LINK_UPLINK_MAX_BYTES = 320 * 1024;
export const LINK_UPLINK_ENTRY_HOST = "relay.myasn.app";
export const HTTPS_ONLY = "https_only";
export const DUPLICATE_CALL = "duplicate_call";

export const LINK_HTTPS_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  "register", "reissue", "invite", "liff_login", "liff_invite_preview", "site_record_write",
  "node_create", "node_claim", "node_rotate_key", "node_setup_request", "cloud_node_create", "cloud_channel_invite",
  "device_code_start", "device_code_poll", "device_code_approve", "device_code_peek", "device_key_publish", "device_key_bind_start", "web_key_publish", "web_ledger_key",
  "link_token", "presence_token",
  "quota_read", "tts",
  "leave", "web_logout", "web_logout_node", "web_logout_all", "device_web_logout_all",
  "web_pin_set", "web_pin_open", "web_lock", "device_web_pin_set",
]);

export type LinkNode = { id: string; bell_topic: string; role: string; tenant_id: string | null };
export type LinkCaller = { node: string; tenant: string; me: LinkNode | null };
export type LinkUplinkDeps = {
  env: (k: string) => string | undefined;
  now: () => number;
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

type Claims = { node: string; tenant: string; key: string | null; bh: string; jti: string; exp: number };
type Call = { a: string; q: Record<string, unknown>; b: unknown; s: string | null; d: string | null; o: string | null; ua: string | null };

export const NODE = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_TAG = /^[0-9a-f]{32}$/;
const ACTION = /^[a-z][a-z0-9_]{0,63}$/;
const enc = new TextEncoder();

export const linkUplinkEnabled = (env: LinkUplinkDeps["env"]) => Boolean(env(LINK_UPLINK_SECRET_ENV));

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const textOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function partBytes(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const partJson = (text: string): unknown => JSON.parse(new TextDecoder().decode(partBytes(text)));

export async function readLinkClaims(secret: string, token: string, scope: string, nowMs: number): Promise<Record<string, unknown> & { exp: number } | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const head = partJson(parts[0]);
    if (!isRecord(head) || head.alg !== "HS256") return null;
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("HMAC", key, partBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`)))) return null;
    const c = partJson(parts[1]);
    if (!isRecord(c) || c.asn_scope !== scope) return null;
    const now = Math.floor(nowMs / 1000);
    const [iat, exp] = [Number(c.iat), Number(c.exp)];
    if (!Number.isInteger(iat) || !Number.isInteger(exp) || exp <= now || exp - iat > LINK_UPLINK_MAX_TTL || iat > now + LINK_UPLINK_IAT_SKEW) return null;
    if (typeof c.asn_tenant !== "string" || !NODE.test(c.asn_tenant) || typeof c.bh !== "string") return null;
    return { ...c, exp };
  } catch {
    return null;
  }
}

async function verifyUplink(secret: string, token: string, nowMs: number): Promise<Claims | null> {
  const c = await readLinkClaims(secret, token, LINK_UPLINK_SCOPE, nowMs);
  if (!c || typeof c.jti !== "string" || !NODE.test(c.jti) || typeof c.asn_node !== "string" || !NODE.test(c.asn_node)) return null;
  if (c.asn_key !== undefined && !(typeof c.asn_key === "string" && KEY_TAG.test(c.asn_key))) return null;
  return { node: c.asn_node, tenant: String(c.asn_tenant), key: typeof c.asn_key === "string" ? c.asn_key : null, bh: String(c.bh), jti: c.jti, exp: c.exp };
}

function parseCall(raw: string): Call | null {
  try {
    const c = JSON.parse(raw);
    if (!isRecord(c) || c.v !== 1 || typeof c.a !== "string" || !ACTION.test(c.a)) return null;
    if (c.q !== undefined && c.q !== null && !isRecord(c.q)) return null;
    return { a: c.a, q: isRecord(c.q) ? c.q : {}, b: c.b ?? null, s: textOf(c.s), d: textOf(c.d), o: textOf(c.o), ua: textOf(c.ua) };
  } catch {
    return null;
  }
}

export function httpsRequestOf(call: Call, web: boolean): Request | null {
  try {
    const url = new URL(`https://${LINK_UPLINK_ENTRY_HOST}/`);
    for (const [k, v] of Object.entries(call.q)) if (["string", "number", "boolean"].includes(typeof v)) url.searchParams.set(k, String(v));
    url.searchParams.set("action", call.a);
    const headers = new Headers({ [ENTRY_HOST_HEADER]: LINK_UPLINK_ENTRY_HOST });
    if (call.s) {
      headers.set(SIGN_HEADER, `Bearer ${call.s}`);
      headers.set("authorization", `Bearer ${call.s}`);
    }
    if (web) {
      if (call.o) headers.set("origin", call.o);
      if (call.d) headers.set(WEB_HEADER, call.d);
      if (call.ua) headers.set("user-agent", call.ua);
    }
    if (call.b === null) return new Request(url, { method: "GET", headers });
    headers.set("content-type", "application/json");
    return new Request(url, { method: "POST", headers, body: JSON.stringify(call.b) });
  } catch {
    return null;
  }
}

export async function serveRelay(
  deps: LinkUplinkDeps,
  req: Request,
  dispatch: (req: Request, link: LinkCaller | null) => Promise<Response>,
): Promise<Response> {
  const secret = deps.env(LINK_UPLINK_SECRET_ENV);
  const token = req.headers.get(LINK_UPLINK_HEADER);
  if (!secret || !token) return await dispatch(req, null);
  const claims = req.method === "POST" ? await verifyUplink(secret, token, deps.now()) : null;
  if (!claims) return json(401, { error: "unauthorized" });
  if (Number(req.headers.get("content-length") ?? 0) > LINK_UPLINK_MAX_BYTES) return json(413, { error: "too_large" });
  const raw = await req.text();
  if (raw.length > LINK_UPLINK_MAX_BYTES) return json(413, { error: "too_large" });
  if (claims.bh !== await bodyHash(raw)) return json(401, { error: "unauthorized" });
  const call = parseCall(raw);
  if (!call) return json(400, { error: "bad_request" });
  if (LINK_HTTPS_ONLY_ACTIONS.has(call.a)) return json(403, { error: HTTPS_ONLY });
  const { node, tenant } = claims;
  let me: LinkNode | null = null;
  if (claims.key) {
    const { data, error } = await deps.rpc("asn_relay_auth_link", { p_node: node, p_tenant: tenant, p_key_tag: claims.key });
    if (error) {
      console.error("link_uplink auth_failed");
      return json(500, { error: "internal" });
    }
    me = Array.isArray(data) && data.length === 1 ? data[0] as LinkNode : null;
    if (!me) return json(401, { error: "unauthorized" });
  }
  const inner = httpsRequestOf(call, me === null);
  if (!inner) return json(400, { error: "bad_request" });
  if (!canResend(call.a, call.b ?? call.q)) {
    const { data, error } = await deps.rpc("asn_relay_link_uplink_once", { p_jti: claims.jti, p_exp: claims.exp });
    if (error || typeof data !== "boolean") {
      console.error("link_uplink once_failed");
      return json(500, { error: "internal" });
    }
    if (!data) return json(409, { error: DUPLICATE_CALL });
  }
  return await dispatch(inner, { node, tenant, me });
}

export const linkCallerRejected = (link: LinkCaller | null, web: { id: string; tenant_id: string | null } | null): boolean =>
  link !== null && link.me === null && (web === null || web.id !== link.node || web.tenant_id !== link.tenant);
