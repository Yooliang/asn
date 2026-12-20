export type WhoamiDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> };

const VERSION_RE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$/;
export const UPDATE_CHANNEL = "stable";

export async function handleWhoami(deps: WhoamiDeps, me: { id: string; bell_topic: string }): Promise<Record<string, unknown>> {
  let latest: string | null = null;
  try {
    const { data, error } = await deps.rpc("asn_relay_latest_version", {});
    if (error) console.warn("whoami latest_version", error);
    else if (typeof data === "string" && VERSION_RE.test(data)) latest = data;
  } catch (e) {
    console.warn("whoami latest_version", e);
  }
  return { node: me.id, bell_topic: me.bell_topic, ...(latest ? { latest_version: latest } : {}), update_channel: UPDATE_CHANNEL };
}
