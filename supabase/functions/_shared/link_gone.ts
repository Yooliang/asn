import { json } from "./http_json.ts";
import { bodyHash, LINK_INTERNAL_SECRET_ENV } from "./link_internal.ts";
import { type LinkUplinkDeps, NODE, readLinkClaims } from "./link_uplink.ts";

export const LINK_GONE_ACTION = "link_gone";
export const LINK_GONE_HEADER = "x-asn-link-gone";
export const LINK_GONE_SCOPE = "link-gone";
export const LINK_GONE_MAX_NODES = 200;
export const LINK_GONE_MAX_BYTES = 32 * 1024;

type Gone = { node: string; at_ms: number };

function parseGone(raw: string): Gone[] | null {
  try {
    const list = JSON.parse(raw)?.nodes;
    if (!Array.isArray(list) || list.length === 0 || list.length > LINK_GONE_MAX_NODES) return null;
    const nodes = list.map((n) => ({ node: n?.node, at_ms: n?.at_ms }));
    return nodes.every((n) => typeof n.node === "string" && NODE.test(n.node) && Number.isSafeInteger(n.at_ms) && n.at_ms > 0) ? nodes : null;
  } catch {
    return null;
  }
}

export async function handleLinkGone(deps: LinkUplinkDeps, req: Request): Promise<Response> {
  const secret = deps.env(LINK_INTERNAL_SECRET_ENV);
  const token = req.headers.get(LINK_GONE_HEADER);
  const claims = secret && token && req.method === "POST" ? await readLinkClaims(secret, token, LINK_GONE_SCOPE, deps.now()) : null;
  if (!claims) return json(401, { error: "unauthorized" });
  if (Number(req.headers.get("content-length") ?? 0) > LINK_GONE_MAX_BYTES) return json(413, { error: "too_large" });
  const raw = await req.text();
  if (raw.length > LINK_GONE_MAX_BYTES) return json(413, { error: "too_large" });
  if (claims.bh !== await bodyHash(raw)) return json(401, { error: "unauthorized" });
  const nodes = parseGone(raw);
  if (!nodes) return json(400, { error: "bad_request" });
  const { error } = await deps.rpc("asn_relay_link_gone", { p_tenant: claims.asn_tenant, p_nodes: nodes });
  if (error) {
    console.error("link_gone failed");
    return json(500, { error: "internal" });
  }
  return json(200, { ok: true });
}
