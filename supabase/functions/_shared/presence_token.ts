import { json } from "./http_json.ts";
import { b64uBytes } from "./signal.ts";

export const PRESENCE_TOKEN_ACTION = "presence_token";
export const PRESENCE_SECRET_ENV = "ASN_PRESENCE_JWT_SECRET";
export const PRESENCE_TOPIC_PREFIX = "asn-pres-";
export const PRESENCE_SCOPE = "presence";
export const PRESENCE_ROLE = "authenticated";
export const PRESENCE_TTL_SECONDS = 30 * 60;
export const PRESENCE_PER_MINUTE = 6;
export const PRESENCE_PER_HOUR = 60;

const enc = new TextEncoder();

export type PresenceMe = { id: string; tenant_id: string | null };

export type PresenceDeps = {
  env: (k: string) => string | undefined;
  now: () => number;
  limiter: { take: (node: string, nowMs: number) => boolean };
};

export type PresenceClaims = {
  role: string;
  sub: string;
  asn_tenant: string;
  asn_node: string;
  asn_scope: string;
  iat: number;
  exp: number;
};

export const presenceEnabled = (env: PresenceDeps["env"]) => Boolean(env(PRESENCE_SECRET_ENV));

export const presenceTopic = (tenant: string) => PRESENCE_TOPIC_PREFIX + tenant;

export function presenceClaims(me: { id: string; tenant_id: string }, nowMs: number): PresenceClaims {
  const iat = Math.floor(nowMs / 1000);
  return {
    role: PRESENCE_ROLE,
    sub: me.id,
    asn_tenant: me.tenant_id,
    asn_node: me.id,
    asn_scope: PRESENCE_SCOPE,
    iat,
    exp: iat + PRESENCE_TTL_SECONDS,
  };
}

export async function signHs256(secret: string, claims: Record<string, unknown>): Promise<string> {
  const head = b64uBytes(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64uBytes(enc.encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64uBytes(new Uint8Array(sig))}`;
}

export function presenceDisabledResponse(): Response {
  return json(404, { error: "not_found" });
}

export async function handlePresenceToken(deps: PresenceDeps, me: PresenceMe, web: boolean): Promise<Response> {
  const secret = deps.env(PRESENCE_SECRET_ENV);
  if (!secret) return presenceDisabledResponse();
  if (web) return json(403, { error: "web_forbidden" });
  if (!me.tenant_id) {
    console.warn("presence_token no_tenant", me.id);
    return json(403, { error: "forbidden" });
  }
  const nowMs = deps.now();
  if (!deps.limiter.take(me.id, nowMs)) {
    console.warn("presence_token rate_limited", me.id);
    return json(429, { error: "rate_limited" });
  }
  try {
    const token = await signHs256(secret, presenceClaims({ id: me.id, tenant_id: me.tenant_id }, nowMs));
    console.info("presence_token ok", me.id);
    const res = json(200, { token, expires_in: PRESENCE_TTL_SECONDS, topic: presenceTopic(me.tenant_id) });
    res.headers.set("cache-control", "no-store");
    return res;
  } catch (e) {
    console.error("presence_token sign_failed", me.id, (e as Error).name);
    return json(500, { error: "internal" });
  }
}
