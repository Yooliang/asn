import { INVITE_CODE_RE } from "./groups.ts";
import { liffOrigins } from "./liff_login.ts";

export const LIFF_PREVIEW_ACTION = "liff_invite_preview";
export const LIFF_PREVIEW_IP_MAX_PER_HOUR = 600;
const TELLS = ["room_closed", "member_limit"];

type Reply = { status: number; body: Record<string, unknown> };

export interface LiffPreviewDeps {
  env: (k: string) => string | undefined;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  sha256Hex: (s: string) => Promise<string>;
}

const fail = (status: number, error: string): Reply => ({ status, body: { error } });
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

async function rpcData(deps: LiffPreviewDeps, fn: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    const { data, error } = await deps.rpc(fn, args);
    if (error) {
      console.error("liff_invite_preview " + fn);
      return null;
    }
    return rec(data);
  } catch {
    console.error("liff_invite_preview " + fn);
    return null;
  }
}

export async function handleLiffInvitePreview(deps: LiffPreviewDeps, req: { origin: string | null; ip: string; body: unknown }): Promise<Reply> {
  const origins = liffOrigins(deps.env);
  if (!req.origin || !origins.includes(req.origin)) return fail(403, "forbidden");
  const code = rec(req.body)?.code;
  if (typeof code !== "string" || !INVITE_CODE_RE.test(code)) return fail(400, "bad_request");

  const hit = await rpcData(deps, "asn_relay_line_login_hit", {
    p_ip_hash: await deps.sha256Hex("liff-preview-ip:" + req.ip), p_line_hash: null, p_ip_max: LIFF_PREVIEW_IP_MAX_PER_HOUR, p_line_max: 1,
  });
  if (!hit) return fail(500, "internal");
  if (hit.error === "rate_limited") return fail(429, "rate_limited");
  if (hit.ok !== true) return fail(500, "internal");

  const peek = await rpcData(deps, "asn_relay_group_invite_peek", { p_code_hash: await deps.sha256Hex(code) });
  if (!peek || (peek.valid !== true && peek.valid !== false)) return fail(500, "internal");
  if (peek.valid !== true) return { status: 200, body: { valid: false, ...(TELLS.includes(String(peek.reason)) ? { reason: peek.reason } : {}) } };
  return { status: 200, body: { valid: true, inviter_name: text(peek.inviter_name), room_name: text(peek.room_name) } };
}
