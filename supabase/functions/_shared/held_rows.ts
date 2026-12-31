// deno-lint-ignore no-explicit-any
type Json = any;

const SEQ_RE = /^\d{1,15}$/;

export const heldTo = (v: unknown): number => {
  const n = typeof v === "string" && SEQ_RE.test(v) ? Number(v) : v;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
};

const without = (messages: Json[], isHeld: (m: Json) => boolean): Json[] =>
  messages.map((m) => {
    if (!isHeld(m)) return m;
    const { body: _held, ...rest } = m;
    return rest;
  });

export function withoutHeldText(messages: Json[], held: unknown): Json[] {
  const to = heldTo(held);
  return to ? without(messages, (m) => m.seq <= to) : messages;
}

export function withoutHeldTalk(messages: Json[], held: unknown): Json[] {
  const { room, from, to } = (held && typeof held === "object" ? held : {}) as Record<string, unknown>;
  const [lo, hi] = [heldTo(from), heldTo(to)];
  return typeof room === "string" && lo && hi ? without(messages, (m) => m.room === room && m.seq >= lo && m.seq <= hi) : messages;
}
