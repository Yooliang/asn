import { json } from "./http_json.ts";

export const EXPLORE_COUNT_ACTION = "explore_count";
export const EXPLORE_PER_MINUTE = 6;
export const EXPLORE_PER_HOUR = 60;
export const EXPLORE_MAX_ITEMS = 100;
export const EXPLORE_MAX_EACH = 5;

export type ExploreItem = { key: string; shows: number; clicks: number };
export type ExploreDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  now: () => number;
  limiter: { take: (source: string, nowMs: number) => boolean };
};

const KEY_RE = /^[a-z0-9_-]{1,40}$/;
const FIELDS = new Set(["key", "shows", "clicks"]);
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= EXPLORE_MAX_EACH;

export function parseExploreItems(body: unknown): ExploreItem[] | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const o = body as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "items") || !Array.isArray(o.items)) return null;
  if (o.items.length < 1 || o.items.length > EXPLORE_MAX_ITEMS) return null;
  const seen = new Set<string>(), out: ExploreItem[] = [];
  for (const it of o.items) {
    if (!it || typeof it !== "object" || Array.isArray(it) || Object.keys(it).some((k) => !FIELDS.has(k))) return null;
    const { key, shows = 0, clicks = 0 } = it as Record<string, unknown>;
    if (typeof key !== "string" || !KEY_RE.test(key) || seen.has(key) || !count(shows) || !count(clicks)) return null;
    seen.add(key);
    out.push({ key, shows, clicks });
  }
  return out;
}

export async function handleExploreCount(deps: ExploreDeps, source: string, body: unknown): Promise<Response> {
  const items = parseExploreItems(body);
  if (!items) return json(400, { error: "bad_request" });
  if (!deps.limiter.take(source, deps.now())) return json(429, { error: "rate_limited" });
  const { data, error } = await deps.rpc("asn_relay_explore_count", { p_items: items });
  if (error) {
    console.error("explore_count failed", (error as { message?: string }).message ?? "unknown");
    return json(500, { error: "internal" });
  }
  const r = data as { error?: string; counted?: number } | null;
  if (r?.error) return json(400, { error: r.error });
  return json(200, { ok: true, counted: r?.counted ?? 0 });
}
