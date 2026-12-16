import { notifyPush, type PushDeps } from "./push_ctl.ts";

export async function pushNoticeIfDue(deps: PushDeps, nodeId: string, kind: "waiting" | "owner_mail" = "waiting", messageId: string | null = null): Promise<void> {
  try {
    if (!deps.fcm) return;
    const { data, error } = await deps.rpc("asn_relay_take_notice_push", { p_node: nodeId });
    if (error) {
      console.warn("notice push take failed", nodeId);
      return;
    }
    if (data?.push !== true) return;
    await notifyPush(deps, kind, nodeId, messageId);
  } catch {
    console.warn("notice push error", nodeId);
  }
}
