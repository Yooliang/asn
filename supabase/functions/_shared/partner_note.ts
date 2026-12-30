import { PARTNER_ID_RE } from "./partner_name.ts";

export const NOTE_MAX_CHARS = 500;

export type NoteParams = { text: string; partner_id: string };

export function parsePartnerNote(b: unknown): { ok: true; value: NoteParams } | { ok: false; error: string } {
  const o = b && typeof b === "object" ? b as Record<string, unknown> : null;
  if (!o || typeof o.text !== "string" || typeof o.partner_id !== "string" || !PARTNER_ID_RE.test(o.partner_id)) return { ok: false, error: "bad_request" };
  const text = o.text.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[^\P{Cc}\n]|\p{Cf}/gu, "").trim();
  if ([...text].length > NOTE_MAX_CHARS) return { ok: false, error: "note_too_long" };
  return { ok: true, value: { text, partner_id: o.partner_id } };
}

export function noteReply(data: Record<string, unknown> | null): { status: number; body: Record<string, unknown> } {
  if (data?.error === "not_found") return { status: 404, body: { error: "partner_not_found" } };
  if (!data || data.error) return { status: 400, body: { error: "bad_request" } };
  return { status: 200, body: data };
}
