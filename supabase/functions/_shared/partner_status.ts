import { PARTNER_ID_RE } from "./partner_name.ts";

export const STATUS_MAX_CHARS = 60;

export type StatusParams = { text: string; partner_id: string };

export function parsePartnerStatus(b: unknown): { ok: true; value: StatusParams } | { ok: false; error: string } {
  const o = b && typeof b === "object" ? b as Record<string, unknown> : null;
  if (!o || typeof o.text !== "string" || typeof o.partner_id !== "string" || !PARTNER_ID_RE.test(o.partner_id)) return { ok: false, error: "bad_request" };
  const text = o.text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim();
  if ([...text].length > STATUS_MAX_CHARS) return { ok: false, error: "status_too_long" };
  return { ok: true, value: { text, partner_id: o.partner_id } };
}

export function parseStatusNudge(b: unknown): string | null {
  const id = b && typeof b === "object" ? (b as Record<string, unknown>).partner_id : null;
  return typeof id === "string" && PARTNER_ID_RE.test(id) ? id : null;
}

type Row = Record<string, unknown>;
const LISTS = ["agents", "offline_agents", "archived_agents"];

export function withStatuses(members: unknown, statuses: unknown): unknown {
  if (!Array.isArray(members) || !statuses || typeof statuses !== "object") return members;
  const by = statuses as Record<string, Row>;
  const add = (a: unknown) => {
    const pid = a && typeof a === "object" ? (a as Row).partner_id : null;
    return typeof pid === "string" && Object.hasOwn(by, pid) ? { ...(a as Row), ...by[pid] } : a;
  };
  return members.map((m: Row) => {
    const out = { ...m };
    for (const k of LISTS) if (Array.isArray(out[k])) out[k] = (out[k] as unknown[]).map(add);
    return out;
  });
}
