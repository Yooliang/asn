// ASN 回報在線狀態與版本（relay 的 asn_presence 動作）。節點取自金鑰（me.id），body 不收節點。
// 規則同資料庫函式 asn_relay_asn_presence_set（這裡先擋掉，少打一次資料庫）：
// 視窗名同 ASN 視窗名（去頭尾空白、1～40 字、不含控制字元）；版本 x.y.z（可接 -預發布）；狀態白名單；個人訊息 ≤ 80 字、可空。
// offline＝ASN 關閉時的最後一次回報，後端刪掉那一列。
import { parseSelfName } from "./node_name.ts";
import { browserLabel } from "./web_session.ts";

export const PSM_MAX = 80;
export const VERSION_RE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(-[0-9A-Za-z.]{1,16})?$/;
export const STATUSES = ["online", "away", "busy", "offline"] as const;
export type AsnStatus = (typeof STATUSES)[number];
export const PLATFORMS = ["linux", "windows", "macos", "android", "ios"] as const;

export const KINDS = ["cloud-agent-node", "cloud-agent-python", "muse"] as const;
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
}

export const CAPS_KEYS = ["login_phone", "ask_serve", "ask_show", "cloud_presence"] as const;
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
  return { window_name, version: o.version, status: o.status as AsnStatus, psm, platform, foreground, ...(caps ? { caps } : {}), ...(kind ? { kind } : {}), ...(update_state ? { update_state } : {}), ...(presence_ready === null ? {} : { presence_ready }) };
}

type PresenceRpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export async function handleWebPresence(
  deps: { rpc: PresenceRpc },
  nodeId: string,
  body: unknown,
  userAgent: string | null,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const raw = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const p = raw ? parseAsnPresence({ ...raw, window_name: browserLabel(userAgent), platform: undefined, caps: undefined }, nodeId) : null;
  if (p === null) return { status: 400, body: { error: "bad_request" } };
  const { data, error } = await deps.rpc("asn_relay_asn_presence_set", {
    p_node: nodeId, p_window: p.window_name, p_version: p.version, p_status: p.status, p_psm: p.psm, p_foreground: p.foreground,
    p_kind: null, p_update_state: null,
  });
  if (error) { console.error(error); return { status: 500, body: { error: "internal" } }; }
  const d = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  if (d.error === "not_found") return { status: 404, body: { error: "not_found" } };
  if (d.error === "too_many") return { status: 429, body: { error: "too_many" } };
  if (d.error) return { status: 400, body: { error: "bad_request" } };
  return { status: 200, body: { ok: true } };
}
