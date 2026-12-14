// 電腦端問「這台的主人要不要在換帳號的畫面自動選繼續」（#2725）：只回這一個布林。
// 節點一律是金鑰所屬的那一台。回不出明確的 true 就當關（電腦端只有收到 true 才代按）。
export type AccountFlagsDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> };

export async function handleAccountFlags(deps: AccountFlagsDeps, nodeId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const { data, error } = await deps.rpc("asn_relay_account_flags", { p_node: nodeId });
  if (error) {
    console.error("account_flags", error);
    return { status: 500, body: { error: "internal" } };
  }
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.error !== undefined) return { status: 403, body: { error: "forbidden" } };
  return { status: 200, body: { other_account_auto: d.other_account_auto === true } };
}
