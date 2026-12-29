import { cleanDisplayName } from "./account.ts";
import { rpcCall } from "./rpc_call.ts";
import { parseOrigins, WEB_DEVICE, type WebGate } from "./web_session.ts";

export const LINE_VERIFY_URL = "https://api.line.me/oauth2/v2.1/verify";
export const LIFF_IP_MAX_PER_HOUR = 600;
export const LIFF_LINE_MAX_PER_5_MIN = 10;
export const LINE_TOO_OFTEN = "line_too_often";
export const LIFF_EMAIL_DOMAIN = "line.invalid";
export const SIGNUP_CONSENT_VERSION = "4409-v1";
export const SIGNUP_CONSENT_REQUIRED = "signup_consent_required";

const LINE_USER_ID = /^U[0-9a-f]{32}$/;
const ID_TOKEN = /^[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,4096}$/;

const failCode = (code: string): Reply => (code === "rate_limited" || code === LINE_TOO_OFTEN ? { status: 429, body: { error: code } } : { status: 500, body: { error: "internal" } });
const call = rpcCall(failCode, false, true);
const isReply = (x: { data: unknown } | Reply): x is Reply => "status" in x;

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
type Reply = { status: number; body: Record<string, unknown> };

export interface LiffSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number | null;
}

export interface LiffDeps {
  env: (k: string) => string | undefined;
  rpc: Rpc;
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
  sha256Hex: (s: string) => Promise<string>;
  randomHex: (bytes: number) => string;
  now: () => number;
  auth: {
    createUser: (a: { email: string; name: string | null }) => Promise<string | null>;
    deleteUser: (id: string) => Promise<void>;
    generateTokenHash: (email: string) => Promise<string | null>;
    exchange: (tokenHash: string) => Promise<LiffSession | null>;
  };
}

export function liffOrigins(env: (k: string) => string | undefined): string[] {
  const channel = (env("ASN_LINE_LOGIN_CHANNEL_ID") ?? "").trim();
  return channel ? parseOrigins(env("ASN_LIFF_ORIGINS")) : [];
}

const fail = (status: number, error: string): Reply => ({ status, body: { error } });
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export interface LineProfile {
  sub: string;
  name: string | null;
}

export async function verifyLineIdToken(deps: Pick<LiffDeps, "fetch" | "now">, idToken: string, channelId: string): Promise<LineProfile | "invalid" | "unavailable"> {
  let res: Awaited<ReturnType<LiffDeps["fetch"]>>;
  try {
    res = await deps.fetch(LINE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id_token: idToken, client_id: channelId }).toString(),
    });
  } catch {
    return "unavailable";
  }
  const j = rec(await res.json().catch(() => null));
  if (!res.ok) return res.status >= 500 || res.status === 429 ? "unavailable" : "invalid";
  if (!j) return "unavailable";
  if (typeof j.sub !== "string" || !LINE_USER_ID.test(j.sub)) return "invalid";
  if (j.aud !== channelId) return "invalid";
  if (j.iss !== "https://access.line.me") return "invalid";
  if (typeof j.exp !== "number" || j.exp * 1000 <= deps.now()) return "invalid";
  return { sub: j.sub, name: cleanDisplayName(j.name) };
}

export async function handleLiffLogin(
  deps: LiffDeps,
  req: { origin: string | null; ip: string; device: string | null; body: unknown; register: (accessToken: string) => Promise<WebGate> },
): Promise<Reply> {
  const channelId = (deps.env("ASN_LINE_LOGIN_CHANNEL_ID") ?? "").trim();
  const origins = liffOrigins(deps.env);
  if (!channelId || !req.origin || !origins.includes(req.origin)) return fail(403, "forbidden");
  if (!req.device || !WEB_DEVICE.test(req.device)) return fail(400, "bad_request");
  const idToken = rec(req.body)?.id_token;
  if (typeof idToken !== "string" || !ID_TOKEN.test(idToken)) return fail(400, "bad_request");
  const consent = rec(req.body)?.consent;
  if (consent !== undefined && typeof consent !== "string") return fail(400, "bad_request");

  const ipHash = await deps.sha256Hex("liff-ip:" + req.ip);
  const hit = async (lineHash: string | null): Promise<Reply | null> => {
    const r = await call(deps, "asn_relay_line_login_hit", { p_ip_hash: lineHash ?? ipHash, p_line_hash: lineHash, p_ip_max: LIFF_IP_MAX_PER_HOUR, p_line_max: LIFF_LINE_MAX_PER_5_MIN });
    if (isReply(r)) return r;
    return rec(r.data)?.ok === true ? null : fail(500, "internal");
  };
  const blockedByIp = await hit(null);
  if (blockedByIp) return blockedByIp;

  const profile = await verifyLineIdToken(deps, idToken, channelId);
  if (profile === "unavailable") return fail(503, "line_unavailable");
  if (profile === "invalid") return fail(401, "unauthorized");
  const blockedByLine = await hit(await deps.sha256Hex("liff-line:" + profile.sub));
  if (blockedByLine) return blockedByLine;

  const found = await call(deps, "asn_relay_line_identity_find", { p_line_user_id: profile.sub });
  if (isReply(found)) return found;
  const f = rec(found.data);
  if (!f) return fail(500, "internal");
  let userId = typeof f.user_id === "string" ? f.user_id : null;
  let email = typeof f.auth_email === "string" ? f.auth_email : null;

  const drop = async (id: string) => {
    try {
      await deps.auth.deleteUser(id);
    } catch {
      console.error("liff_login deleteUser");
    }
  };

  if (!userId || !email) {
    if (consent !== SIGNUP_CONSENT_VERSION) return fail(409, SIGNUP_CONSENT_REQUIRED);
    const fresh = `line-${deps.randomHex(16)}@${LIFF_EMAIL_DOMAIN}`;
    const created = await deps.auth.createUser({ email: fresh, name: profile.name });
    if (!created) return fail(500, "internal");
    const bound = await call(deps, "asn_relay_line_identity_bind", { p_line_user_id: profile.sub, p_user_id: created, p_auth_email: fresh, p_consent_version: SIGNUP_CONSENT_VERSION });
    const b = isReply(bound) ? null : rec(bound.data);
    if (!b || typeof b.user_id !== "string" || typeof b.auth_email !== "string") {
      await drop(created);
      return fail(500, "internal");
    }
    if (b.user_id !== created) await drop(created);
    userId = b.user_id;
    email = b.auth_email;
  }

  const boot = await call(deps, "asn_account_bootstrap", { p_user: userId, p_email: null, p_name: profile.name });
  if (isReply(boot)) return boot;
  if (profile.name) await call(deps, "asn_relay_line_name_follow", { p_user_id: userId, p_line_name: profile.name });

  const tokenHash = await deps.auth.generateTokenHash(email);
  const session = tokenHash ? await deps.auth.exchange(tokenHash) : null;
  if (!session) return fail(500, "internal");
  const gate = await req.register(session.access_token);
  if (gate.kind !== "web") {
    console.error("liff_login register");
    return gate.kind === "reply" && (gate.status === 403 || gate.status === 429) ? { status: gate.status, body: gate.body } : fail(500, "internal");
  }
  return { status: 200, body: { ...session, user_id: userId } };
}
