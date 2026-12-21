import { cleanDisplayName } from "./account.ts";
import { parseOrigins, WEB_DEVICE } from "./web_session.ts";

export const LINE_VERIFY_URL = "https://api.line.me/oauth2/v2.1/verify";
export const LIFF_IP_MAX_PER_HOUR = 60;
export const LIFF_LINE_MAX_PER_HOUR = 10;
export const LIFF_EMAIL_DOMAIN = "line.invalid";

const LINE_USER_ID = /^U[0-9a-f]{32}$/;
const ID_TOKEN = /^[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,4096}$/;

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
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;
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
  if (!res.ok || !j) return res.ok ? "unavailable" : "invalid";
  if (typeof j.sub !== "string" || !LINE_USER_ID.test(j.sub)) return "invalid";
  if (j.aud !== channelId) return "invalid";
  if (j.iss !== "https://access.line.me") return "invalid";
  if (typeof j.exp !== "number" || j.exp * 1000 <= deps.now()) return "invalid";
  return { sub: j.sub, name: cleanDisplayName(j.name) };
}

export async function handleLiffLogin(
  deps: LiffDeps,
  req: { origin: string | null; ip: string; device: string | null; body: unknown; register: (accessToken: string) => Promise<boolean> },
): Promise<Reply> {
  const channelId = (deps.env("ASN_LINE_LOGIN_CHANNEL_ID") ?? "").trim();
  const origins = liffOrigins(deps.env);
  if (!channelId || !req.origin || !origins.includes(req.origin)) return fail(403, "forbidden");
  if (!req.device || !WEB_DEVICE.test(req.device)) return fail(400, "bad_request");
  const idToken = rec(req.body)?.id_token;
  if (typeof idToken !== "string" || !ID_TOKEN.test(idToken)) return fail(400, "bad_request");

  const ipHash = await deps.sha256Hex("liff-ip:" + req.ip);
  const hit = async (lineHash: string | null): Promise<Reply | null> => {
    const { data, error } = await deps.rpc("asn_relay_line_login_hit", { p_ip_hash: ipHash, p_line_hash: lineHash, p_ip_max: LIFF_IP_MAX_PER_HOUR, p_line_max: LIFF_LINE_MAX_PER_HOUR });
    if (error) { console.error("liff_login limiter"); return fail(500, "internal"); }
    const d = rec(data);
    if (d?.error === "rate_limited") return fail(429, "rate_limited");
    return d?.ok === true ? null : fail(500, "internal");
  };
  const blockedByIp = await hit(null);
  if (blockedByIp) return blockedByIp;

  const profile = await verifyLineIdToken(deps, idToken, channelId);
  if (profile === "unavailable") return fail(503, "line_unavailable");
  if (profile === "invalid") return fail(401, "unauthorized");
  const blockedByLine = await hit(await deps.sha256Hex("liff-line:" + profile.sub));
  if (blockedByLine) return blockedByLine;

  const found = await deps.rpc("asn_relay_line_identity_find", { p_line_user_id: profile.sub });
  const f = rec(found.data);
  if (found.error || !f || f.error) { console.error("liff_login find"); return fail(500, "internal"); }
  let userId = typeof f.user_id === "string" ? f.user_id : null;
  let email = typeof f.auth_email === "string" ? f.auth_email : null;

  if (!userId || !email) {
    const fresh = `line-${deps.randomHex(16)}@${LIFF_EMAIL_DOMAIN}`;
    const created = await deps.auth.createUser({ email: fresh, name: profile.name });
    if (!created) { console.error("liff_login create"); return fail(500, "internal"); }
    const boot = await deps.rpc("asn_account_bootstrap", { p_user: created, p_email: null, p_name: profile.name });
    if (boot.error) {
      console.error("liff_login bootstrap");
      await deps.auth.deleteUser(created).catch(() => {});
      return fail(500, "internal");
    }
    const bound = await deps.rpc("asn_relay_line_identity_bind", { p_line_user_id: profile.sub, p_user_id: created, p_auth_email: fresh });
    const b = rec(bound.data);
    if (bound.error || !b || b.error || typeof b.user_id !== "string" || typeof b.auth_email !== "string") {
      console.error("liff_login bind");
      await deps.auth.deleteUser(created).catch(() => {});
      return fail(500, "internal");
    }
    if (b.user_id !== created) await deps.auth.deleteUser(created).catch(() => {});
    userId = b.user_id;
    email = b.auth_email;
  }

  const tokenHash = await deps.auth.generateTokenHash(email);
  const session = tokenHash ? await deps.auth.exchange(tokenHash) : null;
  if (!session) { console.error("liff_login session"); return fail(500, "internal"); }
  if (!(await req.register(session.access_token))) { console.error("liff_login register"); return fail(500, "internal"); }
  return { status: 200, body: { ...session, user_id: userId } };
}
