import { rpcMissing } from "./account_me.ts";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
type Refused = { status: 401 | 500; body: { error: "unauthorized" | "internal"; reason?: "revoked" | "unknown"; code?: "tenant_inactive" } };

export async function refusedKey(rpc: Rpc, keyHash: string): Promise<Refused> {
  const { data, error } = await rpc("asn_relay_key_state", { p_key_hash: keyHash });
  if (error) {
    console.error("key_state", error);
    return rpcMissing(error) ? { status: 401, body: { error: "unauthorized" } } : { status: 500, body: { error: "internal" } };
  }
  const reason = data === "revoked" ? "revoked" : "unknown";
  return { status: 401, body: { error: "unauthorized", reason, ...(data === "tenant_inactive" ? { code: data } : {}) } };
}
