const HIDDEN = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const SEEN = /[^\p{Cc}\p{Cf}\p{Z}\p{M}\u115f\u1160\u2800\u3164\uffa0]/u;

export function visibleName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(HIDDEN, "").trim() : "";
  return SEEN.test(name) ? name : "";
}
