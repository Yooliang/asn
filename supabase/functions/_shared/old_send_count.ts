import { type RpcFn } from "./account_me.ts";

export async function countOldSend(rpc: RpcFn, node: string, msgId: string, timeoutMs = 1500): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), timeoutMs); });
  try {
    const got = await Promise.race([rpc("asn_relay_old_send_count", { p_node: node, p_msg_id: msgId }), late]);
    if (got === "late") {
      console.warn("old_send_count late");
      return null;
    }
    if (got.error) {
      console.error("old_send_count", got.error);
      return null;
    }
    const route = (got.data as { route?: unknown } | null)?.route;
    if (typeof route !== "string") console.error("old_send_count", got.data);
    return typeof route === "string" ? route : null;
  } catch (e) {
    console.error("old_send_count", e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
