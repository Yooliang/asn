import { CLOUD_AGENT_VERSION } from "./cloud_agent_version.ts";

export const UPDATE_CHANNEL = "stable";

export const whoamiBody = (me: { id: string; bell_topic: string }): Record<string, unknown> => ({
  node: me.id, bell_topic: me.bell_topic, latest_version: CLOUD_AGENT_VERSION, update_channel: UPDATE_CHANNEL,
});
