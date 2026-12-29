type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
type Refused = { error: "unauthorized"; reason?: "revoked" | "unknown"; code?: "tenant_inactive" };

export async function refusedKey(rpc: Rpc, keyHash: string): Promise<Refused> {
  const { data, error } = await rpc("asn_relay_key_state", { p_key_hash: keyHash });
  if (error) {
    console.error("key_state", error);
    return { error: "unauthorized" };
  }
  if (data === "tenant_inactive") return { error: "unauthorized", reason: "unknown", code: "tenant_inactive" };
  return { error: "unauthorized", reason: data === "revoked" ? "revoked" : "unknown" };
}
