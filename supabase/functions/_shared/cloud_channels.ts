import { cleanDisplayName } from "./account.ts";
import { NODE_ID_RE } from "./id_format.ts";
import { CLOUD_EXPIRES_IN_SECONDS, deviceCodeHash, type DeviceCodeDeps, type DeviceCodeReply, signedInUser } from "./device_code.ts";

export const CLOUD_CHANNEL_ACCOUNT_ACTIONS = new Set(["cloud_channel_list", "cloud_channel_invite"]);
export const CLOUD_CHANNELS_REPORT = "cloud_channels_report";
export const CHANNEL_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const CHANNELS_MAX = 50;
export const CHANNEL_NAME_MAX = 60;

export interface CloudChannel {
  key: string;
  name: string;
  self: boolean;
}

export type CloudChannelDeps = Pick<DeviceCodeDeps, "rpc" | "verifyJwt" | "sha256Hex" | "newSecrets"> & {
  newJoinCode: () => string;
};

const asObj = (b: unknown): Record<string, unknown> => (b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const internal = (): DeviceCodeReply => ({ status: 500, body: { error: "internal" } });
const hasCtl = (s: string) => /[\u0000-\u001f\u007f-\u009f]/.test(s);

const ERR_STATUS: Record<string, number> = {
  bad_request: 400,
  forbidden: 403,
  not_found: 404,
  self: 409,
  already_joined: 409,
  rate_limited: 429,
  too_many: 429,
  tenant_inactive: 403,
};

export function parseChannelReport(body: unknown): CloudChannel[] | null {
  const list = asObj(body).channels;
  if (!Array.isArray(list) || list.length > CHANNELS_MAX) return null;
  const out: CloudChannel[] = [];
  const seen = new Set<string>();
  let selfCount = 0;
  for (const raw of list) {
    const c = asObj(raw);
    if (typeof c.key !== "string" || !CHANNEL_KEY_RE.test(c.key) || seen.has(c.key)) return null;
    if (typeof c.name !== "string") return null;
    const name = c.name.trim();
    if (!name || Array.from(name).length > CHANNEL_NAME_MAX || hasCtl(name)) return null;
    if (c.self !== undefined && c.self !== null && typeof c.self !== "boolean") return null;
    const self = c.self === true;
    if (self) selfCount++;
    seen.add(c.key);
    out.push({ key: c.key, name, self });
  }
  return selfCount > 1 ? null : out;
}

export async function handleCloudChannelsReport(
  deps: Pick<DeviceCodeDeps, "rpc">,
  nodeId: string,
  body: unknown,
): Promise<DeviceCodeReply> {
  const channels = parseChannelReport(body);
  if (!channels) return { status: 400, body: { error: "bad_request" } };
  const { data, error } = await deps.rpc("asn_cloud_channels_report", { p_node: nodeId, p_channels: channels });
  if (error) { console.error("cloud_channels_report", error); return internal(); }
  const d = asObj(data);
  if (typeof d.error === "string") return { status: ERR_STATUS[d.error] ?? 400, body: { error: d.error } };
  return { status: 200, body: { ok: true, count: typeof d.count === "number" ? d.count : channels.length } };
}

function joinedOf(v: unknown): { node: string; name: string; state: "waiting" | "joined" } | null {
  const j = asObj(v);
  if (typeof j.node !== "string" || typeof j.name !== "string") return null;
  return { node: j.node, name: j.name, state: j.state === "waiting" ? "waiting" : "joined" };
}

export async function handleCloudChannelAccountAction(
  deps: CloudChannelDeps,
  action: string,
  req: { authHeader: string | null; body: unknown },
): Promise<DeviceCodeReply> {
  const who = await signedInUser(deps, req.authHeader);
  if ("reply" in who) return who.reply;
  const b = asObj(req.body);
  if (typeof b.node !== "string" || !NODE_ID_RE.test(b.node)) return { status: 400, body: { error: "bad_request" } };

  if (action === "cloud_channel_list") {
    const { data, error } = await deps.rpc("asn_cloud_channel_list", { p_user: who.user.id, p_node: b.node });
    if (error) { console.error("cloud_channel_list", error); return internal(); }
    const d = asObj(data);
    if (typeof d.error === "string") return { status: ERR_STATUS[d.error] ?? 400, body: { error: d.error } };
    const channels = (Array.isArray(d.channels) ? d.channels : []).map(asObj)
      .filter((c) => typeof c.key === "string" && typeof c.name === "string")
      .map((c) => ({ key: c.key as string, name: c.name as string, self: c.self === true, joined: c.self === true ? null : joinedOf(c.joined) }));
    return { status: 200, body: { channels, reported_at: typeof d.reported_at === "string" ? d.reported_at : null } };
  }

  if (action === "cloud_channel_invite") {
    const label = cleanDisplayName(b.label);
    if (typeof b.channel !== "string" || !CHANNEL_KEY_RE.test(b.channel) || label === null) return { status: 400, body: { error: "bad_request" } };
    for (let i = 0; i < 5; i++) {
      const joinCode = deps.newJoinCode();
      const { bellTopic } = deps.newSecrets();
      const { data, error } = await deps.rpc("asn_cloud_channel_invite", {
        p_user: who.user.id, p_node: b.node, p_channel: b.channel, p_label: label,
        p_device_hash: await deviceCodeHash(deps.sha256Hex, joinCode),
        p_spare_hash: await deps.sha256Hex("dc-channel-spare:" + crypto.randomUUID()),
        p_bell_topic: bellTopic,
      });
      if (error) { console.error("cloud_channel_invite", error); return internal(); }
      const d = asObj(data);
      if (d.error === "collision") continue;
      if (typeof d.error === "string") {
        return { status: ERR_STATUS[d.error] ?? 400, body: d.error === "already_joined" && typeof d.name === "string" ? { error: d.error, name: d.name } : { error: d.error } };
      }
      return { status: 200, body: { ok: true, id: d.id, name: d.name, join_code: joinCode, expires_in: CLOUD_EXPIRES_IN_SECONDS } };
    }
    return internal();
  }

  return { status: 404, body: { error: "not_found" } };
}
