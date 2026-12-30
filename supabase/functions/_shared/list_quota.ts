import type { RpcFn } from "./account_me.ts";
import { askOrSkip, EXTRA_WAIT_MS } from "./ask_or_skip.ts";
import { withStatuses } from "./partner_status.ts";

export async function withListQuota(rpc: RpcFn, nodeId: string, members: unknown, asked: unknown, waitMs = EXTRA_WAIT_MS): Promise<unknown> {
  if (asked !== "1") return members;
  return withStatuses(members, await askOrSkip(rpc, "asn_relay_partner_quotas", { p_node: nodeId }, waitMs));
}
