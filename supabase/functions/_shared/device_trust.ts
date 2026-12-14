export type TrustRpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export async function deviceKeyTrusted(rpc: TrustRpc, asker: string, node: unknown, signPub: unknown): Promise<boolean> {
  if (typeof node !== "string" || typeof signPub !== "string") return false;
  const { data, error } = await rpc("asn_device_key_trusted", { p_asker: asker, p_node: node, p_sign_pub: signPub });
  if (error) console.error("asn_device_key_trusted", error);
  return data === true;
}
