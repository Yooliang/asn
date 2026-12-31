import { rpcMissing } from "./account_me.ts";
import { parseSelfName } from "./node_name.ts";
import { rpcCall } from "./rpc_call.ts";
import { browserLabel } from "./web_session.ts";

export const PSM_MAX = 80;
export const VERSION_RE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$/;
export const STATUSES = ["online", "away", "busy", "offline"] as const;
export type AsnStatus = (typeof STATUSES)[number];
export const PLATFORMS = ["linux", "windows", "macos", "android", "ios"] as const;

export const KINDS = ["cloud-agent-node", "cloud-agent-python", "muse", "headless"] as const;
export type AsnKind = (typeof KINDS)[number];
export const UPDATE_STATES = ["current", "available", "failed"] as const;
export type UpdateState = (typeof UPDATE_STATES)[number];

export interface AsnPresence {
  window_name: string;
  version: string;
  presence_ready?: boolean;
  status: AsnStatus;
  psm: string | null;
  platform: string | null;
  foreground: boolean | null;
  caps?: Record<string, number>;
  kind?: AsnKind;
  update_state?: UpdateState;
  again?: true;
  next_within?: number;
}

export const NEXT_WITHIN_MAX = 86400;

export const CAPS_KEYS = ["login_phone", "login_grok", "login_minimax", "ask_serve", "ask_show", "cloud_presence", "partner_ops", "dm_sync", "residency", "screen_read", "codex_no_login", "login_window"] as const;
const CAPS_MAX = 99;

export function parseNodeCaps(v: unknown): Record<string, number> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, number> = {};
  for (const k of CAPS_KEYS) {
    const n = (v as Record<string, unknown>)[k];
    if (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= CAPS_MAX) out[k] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function parseAsnPresence(b: unknown, nodeId: string | null = null): AsnPresence | null {
  if (!b || typeof b !== "object") return null;
  const o = b as Record<string, unknown>;
  const window_name = parseSelfName(o.window_name, nodeId);
  if (window_name === null) return null;
  if (typeof o.version !== "string" || !VERSION_RE.test(o.version)) return null;
  if (typeof o.status !== "string" || !(STATUSES as readonly string[]).includes(o.status)) return null;
  let psm: string | null = null;
  if (o.psm !== undefined && o.psm !== null) {
    if (typeof o.psm !== "string") return null;
    const t = o.psm.trim();
    if (Array.from(t).length > PSM_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(t)) return null;
    psm = t === "" ? null : t;
  }
  const platform = typeof o.platform === "string" && (PLATFORMS as readonly string[]).includes(o.platform) ? o.platform : null;
  const foreground = typeof o.foreground === "boolean" ? o.foreground : null;
  const caps = parseNodeCaps(o.caps);
  const kind = typeof o.kind === "string" && (KINDS as readonly string[]).includes(o.kind) ? (o.kind as AsnKind) : null;
  const update_state = typeof o.update_state === "string" && (UPDATE_STATES as readonly string[]).includes(o.update_state) ? (o.update_state as UpdateState) : null;
  const presence_ready = typeof o.presence_ready === "boolean" ? o.presence_ready : null;
  const next_within = typeof o.next_within === "number" && Number.isInteger(o.next_within) && o.next_within >= 1 && o.next_within <= NEXT_WITHIN_MAX ? o.next_within : null;
  return { ...(next_within === null ? {} : { next_within }), window_name, version: o.version, status: o.status as AsnStatus, psm, platform, foreground, ...(caps ? { caps } : {}), ...(kind ? { kind } : {}), ...(update_state ? { update_state } : {}), ...(presence_ready === null ? {} : { presence_ready }), ...(o.again === true ? { again: true as const } : {}) };
}

type PresenceRpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export async function writePresence(rpc: PresenceRpc, node: string, p: AsnPresence, web: boolean): Promise<{ data: unknown; error: unknown }> {
  const r = await rpc("asn_relay_asn_presence_set", {
    p_node: node, p_window: p.window_name, p_version: p.version, p_status: p.status, p_psm: p.psm, p_foreground: p.foreground,
    p_kind: web ? null : p.kind ?? null, p_update_state: web ? null : p.update_state ?? null,
  });
  const d = r.data as Record<string, unknown> | null;
  if (r.error || !d || d.error || p.next_within === undefined || p.status === "offline") return r;
  try {
    const live = await rpc("asn_relay_presence_live", { p_node: node, p_asn_window: p.window_name, p_next_within: p.next_within });
    if (live.error) {
      if (rpcMissing(live.error)) console.warn("asn_presence: 資料庫還沒有有效期函式，照舊五分鐘", node);
      else console.error("asn_presence live", node, live.error);
      return r;
    }
    const refused = (live.data as { error?: unknown } | null)?.error;
    if (refused) {
      console.error("asn_presence live refused", node, refused);
      return r;
    }
    return { data: { ...d, ...liveSecondsOf(live.data) }, error: null };
  } catch (e) {
    console.error("asn_presence live", node, String(e));
    return r;
  }
}

export const liveSecondsOf = (d: unknown): { live_seconds?: number } => {
  const v = (d as { live_seconds?: unknown } | null)?.live_seconds;
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? { live_seconds: v } : {};
};

const askUpdate = rpcCall(() => null);

export async function pollUpdate(rpc: PresenceRpc, node: string, p: Pick<AsnPresence, "version" | "again">): Promise<Record<string, unknown>> {
  const r = await askUpdate({ rpc }, "asn_relay_asn_update_poll", { p_node: node, p_version: p.version, ...(p.again === true ? { p_again: true } : {}) }, { p_node: node, p_version: p.version });
  if (r?.data?.requested !== true) return {};
  return { update_requested: true, ...(r.data.request ? { update_request: r.data.request } : {}) };
}

export async function handleWebPresence(
  deps: { rpc: PresenceRpc; afterSet?: (data: unknown) => void },
  nodeId: string,
  body: unknown,
  userAgent: string | null,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const p = raw ? parseAsnPresence({ ...raw, window_name: browserLabel(userAgent) }, nodeId) : null;
  if (p === null) return { status: 400, body: { error: "bad_request" } };
  const { data, error } = await writePresence(deps.rpc, nodeId, p, true);
  if (error) { console.error(error); return { status: 500, body: { error: "internal" } }; }
  const d = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  if (d.error === "not_found") return { status: 404, body: { error: "not_found" } };
  if (d.error === "too_many") return { status: 429, body: { error: "too_many" } };
  if (d.error) return { status: 400, body: { error: "bad_request" } };
  deps.afterSet?.(d);
  return { status: 200, body: { ok: true, ...dmRoomsFlag(d), ...liveSecondsOf(d) } };
}

export const dmRoomsFlag = (d: unknown): { dm_rooms?: true } => ((d as { dm_rooms?: unknown } | null)?.dm_rooms === true ? { dm_rooms: true } : {});
