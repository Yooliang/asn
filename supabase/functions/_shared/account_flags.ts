import { accountSecurity } from "./account_security.ts";

export type AccountFlagsDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> };

export async function handleAccountFlags(deps: AccountFlagsDeps, nodeId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const { data, error } = await deps.rpc("asn_relay_account_flags", { p_node: nodeId });
  if (error) {
    console.error("account_flags", error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.error !== undefined) return { status: 403, body: { error: "forbidden" } };
  const security = accountSecurity(d.security);
  return { status: 200, body: { other_account_auto: d.other_account_auto === true, ...(security ? { security } : {}) } };
}

export async function keepPhotoLocation(deps: AccountFlagsDeps, nodeId: string): Promise<boolean> {
  const r = await handleAccountFlags(deps, nodeId);
  return r.status === 200 && (r.body.security as { keep_photo_location?: unknown } | undefined)?.keep_photo_location === true;
}
