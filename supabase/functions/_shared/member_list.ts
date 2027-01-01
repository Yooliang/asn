import type { RpcFn } from "./account_me.ts";
import { withStatuses } from "./partner_status.ts";

export type MemberList = { error: unknown; members: unknown; statusError: unknown };

export async function readMembers(rpc: RpcFn, me: { id: string; tenant_id: string | null }, web: boolean): Promise<MemberList> {
  const { data, error } = await rpc("asn_relay_list", { p_tenant: me.tenant_id, ...(web ? { p_include_web: true } : {}) });
  if (error) return { error, members: null, statusError: null };
  const statuses = await rpc("asn_relay_partner_statuses", { p_node: me.id });
  return { error: null, members: withStatuses(data, statuses.data), statusError: statuses.error };
}
