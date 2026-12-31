// deno-lint-ignore no-explicit-any
type Row = any;

export function withSecondsLeft(rows: unknown, nowMs = Date.now()): Row[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((r: Row) => {
    const until = r && typeof r === "object" ? Date.parse(r.expires_at) : NaN;
    return Number.isFinite(until) ? { ...r, seconds_left: Math.max(0, Math.floor((until - nowMs) / 1000)) } : r;
  });
}
