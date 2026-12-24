type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export async function refusedKey(rpc: Rpc, keyHash: string): Promise<{ error: "unauthorized"; reason?: "revoked" | "unknown" }> {
  const { data, error } = await rpc("asn_relay_key_state", { p_key_hash: keyHash });
  if (error) {
    console.error("key_state", error);
    return { error: "unauthorized" };
  }
  return { error: "unauthorized", reason: data === "revoked" ? "revoked" : "unknown" };
}
