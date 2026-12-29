// deno-lint-ignore no-explicit-any
type Json = any;

const SEQ_RE = /^\d{1,15}$/;

export const heldTo = (v: unknown): number => {
  const n = typeof v === "string" && SEQ_RE.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
};

export function withoutHeldText(messages: Json[], held: unknown): Json[] {
  const to = heldTo(held);
  if (!to) return messages;
  return messages.map((m) => {
    if (!(m.seq <= to)) return m;
    const { body: _held, ...rest } = m;
    return rest;
  });
}
