import { b64uBytes, sha256Hex } from "./signal.ts";
import { signHs256 } from "./presence_token.ts";

export const LINK_INTERNAL_SECRET_ENV = "ASN_LINK_INTERNAL_SECRET";
export const LINK_INTERNAL_URL_ENV = "ASN_LINK_INTERNAL_URL";
export const LINK_INTERNAL_SCOPE = "link-internal";
export const LINK_INTERNAL_TTL_SECONDS = 30;
export const LINK_INTERNAL_TIMEOUT_MS = 3000;

export type LinkInternalDeps = {
  env: (k: string) => string | undefined;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
};

export type LinkFrame = { v: 1; t: string } & Record<string, unknown>;
type LinkCommand = { v: 1; op: "push" | "news"; nodes: string[]; frame: LinkFrame } | { v: 1; op: "revoke"; node?: string };

export const linkInternalEnabled = (env: LinkInternalDeps["env"]) => Boolean(env(LINK_INTERNAL_SECRET_ENV) && env(LINK_INTERNAL_URL_ENV));

const bytesOfHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
export const bodyHash = async (body: string) => b64uBytes(bytesOfHex(await sha256Hex(body)));
const outcomeOf = (e: unknown) => ((e as Error)?.name === "TimeoutError" ? "timeout" : "unreachable");

async function callLink(deps: LinkInternalDeps, tenant: string | null, command: LinkCommand): Promise<Record<string, unknown> | null> {
  const secret = deps.env(LINK_INTERNAL_SECRET_ENV);
  const url = deps.env(LINK_INTERNAL_URL_ENV);
  if (!secret || !url || !tenant) return null;
  try {
    const body = JSON.stringify(command);
    const iat = Math.floor(deps.now() / 1000);
    const token = await signHs256(secret, {
      asn_scope: LINK_INTERNAL_SCOPE,
      asn_tenant: tenant,
      iat,
      exp: iat + LINK_INTERNAL_TTL_SECONDS,
      bh: await bodyHash(body),
    });
    const res = await deps.fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(LINK_INTERNAL_TIMEOUT_MS),
    });
    if (res.ok) return await res.json();
    console.warn("link_internal", command.op, "rejected", res.status);
    await res.body?.cancel();
  } catch (e) {
    console.warn("link_internal", command.op, outcomeOf(e));
  }
  return null;
}

const countOf = (v: unknown) => (typeof v === "number" ? v : 0);

export async function pushLink(deps: LinkInternalDeps, tenant: string | null, nodes: string[], frame: LinkFrame): Promise<number> {
  if (nodes.length === 0) return 0;
  return countOf((await callLink(deps, tenant, { v: 1, op: "push", nodes, frame }))?.delivered);
}

export async function newsLink(deps: LinkInternalDeps, tenant: string | null, nodes: string[], frame: LinkFrame): Promise<number> {
  if (nodes.length === 0) return 0;
  return countOf((await callLink(deps, tenant, { v: 1, op: "news", nodes, frame }))?.delivered);
}

export async function revokeLink(deps: LinkInternalDeps, tenant: string | null, node?: string): Promise<number> {
  return countOf((await callLink(deps, tenant, { v: 1, op: "revoke", ...(node === undefined ? {} : { node }) }))?.closed);
}

export const revokeLinks = (deps: LinkInternalDeps, tenant: string | null, nodes: string[]): Promise<number[]> =>
  Promise.all(nodes.map((node) => revokeLink(deps, tenant, node)));
