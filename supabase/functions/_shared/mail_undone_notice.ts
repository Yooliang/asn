import { PARTNER_ID_RE } from "./partner_name.ts";

const KINDS = ["gave_up", "behind", "no_reply"] as const;

export type MailUndoneNotice = { kind: (typeof KINDS)[number]; count: number; hours: number | null; partnerId: string | null };

const whole = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max;

export function parseMailUndoneNotice(b: unknown): MailUndoneNotice | null {
  if (b === null || typeof b !== "object" || Array.isArray(b)) return null;
  const { kind: said, count, hours = null, partner_id: partnerId = null } = b as Record<string, unknown>;
  const kind = KINDS.find((k) => k === said);
  if (!kind || !whole(count, 9999) || (kind === "gave_up") !== (hours === null)) return null;
  if (hours !== null && !whole(hours, 2160)) return null;
  if (partnerId !== null && (typeof partnerId !== "string" || !PARTNER_ID_RE.test(partnerId))) return null;
  return { kind, count, hours, partnerId };
}
