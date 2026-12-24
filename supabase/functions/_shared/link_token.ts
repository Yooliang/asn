import { json } from "./http_json.ts";
import { signHs256 } from "./presence_token.ts";

export const LINK_TOKEN_ACTION = "link_token";
export const LINK_SECRET_ENV = "ASN_LINK_TOKEN_SECRET";
export const LINK_SCOPE = "link";
export const LINK_TOKEN_TTL_SECONDS = 90;
export const LINK_PER_MINUTE = 12;
export const LINK_PER_HOUR = 120;

export type LinkMe = { id: string; tenant_id: string | null; ends_at?: number };

export type LinkDeps = {
  env: (k: string) => string | undefined;
  now: () => number;
  limiter: { take: (node: string, nowMs: number) => boolean };
};

export type LinkClaims = {
  asn_scope: string;
  asn_tenant: string;
  asn_node: string;
  jti: string;
  iat: number;
  exp: number;
  asn_until?: number;
};

export const linkEnabled = (env: LinkDeps["env"]) => Boolean(env(LINK_SECRET_ENV));

export function linkClaims(me: { id: string; tenant_id: string; ends_at?: number }, nowMs: number, jti: string = crypto.randomUUID()): LinkClaims {
  const iat = Math.floor(nowMs / 1000);
  const until = me.ends_at === undefined ? {} : { asn_until: me.ends_at };
  return { asn_scope: LINK_SCOPE, asn_tenant: me.tenant_id, asn_node: me.id, jti, iat, exp: iat + LINK_TOKEN_TTL_SECONDS, ...until };
}

export function linkDisabledResponse(): Response {
  return json(404, { error: "not_found" });
}

export async function handleLinkToken(deps: LinkDeps, me: LinkMe, web: boolean): Promise<Response> {
  const secret = deps.env(LINK_SECRET_ENV);
  if (!secret) return linkDisabledResponse();
  if (web) return json(403, { error: "web_forbidden" });
  if (!me.tenant_id) {
    console.warn("link_token no_tenant", me.id);
    return json(403, { error: "forbidden" });
  }
  const nowMs = deps.now();
  if (!deps.limiter.take(me.id, nowMs)) {
    console.warn("link_token rate_limited", me.id);
    return json(429, { error: "rate_limited" });
  }
  try {
    const token = await signHs256(secret, linkClaims({ ...me, tenant_id: me.tenant_id }, nowMs));
    console.info("link_token ok", me.id);
    const res = json(200, { token, expires_in: LINK_TOKEN_TTL_SECONDS });
    res.headers.set("cache-control", "no-store");
    return res;
  } catch (e) {
    console.error("link_token sign_failed", me.id, (e as Error).name);
    return json(500, { error: "internal" });
  }
}
