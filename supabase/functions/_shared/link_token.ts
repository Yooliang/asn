import { json } from "./http_json.ts";
import { linkInternalEnabled } from "./link_internal.ts";
import { LINK_COMMANDS } from "./link_push.ts";
import { linkUplinkEnabled } from "./link_uplink.ts";
import { signHs256 } from "./presence_token.ts";
import { sha256Hex } from "./signal.ts";

export const LINK_TOKEN_ACTION = "link_token";
export const LINK_SECRET_ENV = "ASN_LINK_TOKEN_SECRET";
export const LINK_WEB_ENV = "ASN_LINK_WEB";
export const LINK_WEB_UPLINK_ENV = "ASN_LINK_WEB_UPLINK";
export const LINK_ACCOUNT_FN = "asn_relay_link_account";
export const LINK_KEY_UNTIL_FN = "asn_relay_link_key_until";
export const LINK_KEY_GRACE_SECONDS = 600;
export const LINK_SCOPE = "link";
export const LINK_TOKEN_TTL_SECONDS = 90;
export const LINK_PER_MINUTE = 12;
export const LINK_PER_HOUR = 120;

export type LinkMe = { id: string; tenant_id: string | null; ends_at?: number; key_hash?: string };

export type LinkRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;

export type LinkDeps = {
  env: (k: string) => string | undefined;
  now: () => number;
  limiter: { take: (node: string, nowMs: number) => boolean };
  rpc: LinkRpc;
};

export type LinkClaims = {
  asn_scope: string;
  asn_tenant: string;
  asn_node: string;
  jti: string;
  asn_key?: string;
  iat: number;
  exp: number;
  asn_until?: number;
};

export const linkEnabled = (env: LinkDeps["env"]) => Boolean(env(LINK_SECRET_ENV));
export const linkWebEnabled = (env: LinkDeps["env"]) => linkEnabled(env) && env(LINK_WEB_ENV) === "1";
export const webUplinkEnabled = (env: LinkDeps["env"]) => linkUplinkEnabled(env) && env(LINK_WEB_UPLINK_ENV) === "1";

async function accountFlag(deps: Pick<LinkDeps, "env" | "rpc">, node: string): Promise<boolean | undefined> {
  if (!linkInternalEnabled(deps.env)) return false;
  try {
    const { data, error } = await deps.rpc(LINK_ACCOUNT_FN, { p_node: node });
    if (!error) return data === true;
  } catch {
    console.warn("link_token account_flag_threw", node);
    return undefined;
  }
  console.warn("link_token account_flag_failed", node);
  return undefined;
}

const accountPushes = async (deps: Pick<LinkDeps, "env" | "rpc">, node: string): Promise<boolean> => (await accountFlag(deps, node)) === true;

export const webLinkOn = async (deps: Pick<LinkDeps, "env" | "rpc">, me: Pick<LinkMe, "id">): Promise<boolean> =>
  linkWebEnabled(deps.env) && await accountPushes(deps, me.id);

export const webLinkCaps = async (deps: Pick<LinkDeps, "env" | "rpc">, node: string, web: boolean): Promise<{ web_link?: true; web_uplink?: true }> =>
  web && await webLinkOn(deps, { id: node }) ? { web_link: true, ...(webUplinkEnabled(deps.env) ? { web_uplink: true } : {}) } : {};

export function linkClaims(me: { id: string; tenant_id: string; ends_at?: number }, nowMs: number, jti: string = crypto.randomUUID()): LinkClaims {
  const iat = Math.floor(nowMs / 1000);
  const until = me.ends_at === undefined ? {} : { asn_until: me.ends_at };
  return { asn_scope: LINK_SCOPE, asn_tenant: me.tenant_id, asn_node: me.id, jti, iat, exp: iat + LINK_TOKEN_TTL_SECONDS, ...until };
}

export const linkKeyTag = async (keyHash: string) => (await sha256Hex("asn-link-key:" + keyHash)).slice(0, 32);

async function keyEnds(deps: Pick<LinkDeps, "rpc">, me: LinkMe, nowMs: number): Promise<{ ends_at?: number } | null> {
  if (!me.key_hash) return {};
  const now = Math.floor(nowMs / 1000);
  const { data, error } = await Promise.resolve(deps.rpc(LINK_KEY_UNTIL_FN, { p_node: me.id, p_key_hash: me.key_hash }))
    .catch(() => ({ data: null, error: true }));
  if (error) {
    console.warn("link_token key_until_failed", me.id);
    return { ends_at: now + LINK_KEY_GRACE_SECONDS };
  }
  const found = data as { current?: unknown; until?: unknown } | null;
  if (found?.current === true) return {};
  const until = found?.until;
  return typeof until === "number" && Number.isInteger(until) && until > now ? { ends_at: until } : null;
}

export function linkDisabledResponse(): Response {
  return json(404, { error: "not_found" });
}

export async function handleLinkToken(deps: LinkDeps, me: LinkMe, web: boolean): Promise<Response> {
  const secret = deps.env(LINK_SECRET_ENV);
  if (!secret) return linkDisabledResponse();
  if (web && !(await webLinkOn(deps, me))) return json(403, { error: "web_forbidden" });
  if (!me.tenant_id) {
    console.warn("link_token no_tenant", me.id);
    return json(403, { error: "forbidden" });
  }
  const nowMs = deps.now();
  if (!deps.limiter.take(me.id, nowMs)) {
    console.warn("link_token rate_limited", me.id);
    return json(429, { error: "rate_limited" });
  }
  const ends = await keyEnds(deps, me, nowMs);
  if (!ends) {
    console.warn("link_token key_ended", me.id);
    return json(401, { error: "unauthorized" });
  }
  const flag = web ? undefined : await accountFlag(deps, me.id);
  if (!web && flag === undefined) return json(503, { error: "unavailable" });
  if (!web && flag !== true) {
    console.warn("link_token account_off", me.id);
    return json(403, { error: "link_off" });
  }
  try {
    const claims = linkClaims({ ...me, tenant_id: me.tenant_id, ...ends }, nowMs);
    if (me.key_hash && linkUplinkEnabled(deps.env)) claims.asn_key = await linkKeyTag(me.key_hash);
    const pushes = flag === true;
    const token = await signHs256(secret, claims);
    console.info("link_token ok", me.id);
    const res = json(200, { token, expires_in: LINK_TOKEN_TTL_SECONDS, ...(pushes ? { push: true, push_cmds: LINK_COMMANDS } : {}) });
    res.headers.set("cache-control", "no-store");
    return res;
  } catch (e) {
    console.error("link_token sign_failed", me.id, (e as Error).name);
    return json(500, { error: "internal" });
  }
}
