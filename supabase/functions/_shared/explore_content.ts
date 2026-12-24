import { json } from "./http_json.ts";

export const EXPLORE_CONTENT_ACTION = "explore_content";
export const EXPLORE_CONTENT_SECONDS = 60;
export const EXPLORE_MEMO_MS = 5_000;
export const EXPLORE_EMPTY = { version: 1, rev: 1, published_at: "1970-01-01T00:00:00Z", news_categories: [], product_categories: [], ads: [], news: [], products: [] } as const;

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
type Content = { rev: number; body: string };

async function load(rpc: Rpc): Promise<Content | null> {
  const { data, error } = await rpc("asn_relay_explore_content", {});
  const r = data as { rev?: unknown; doc?: unknown } | null;
  if (error || !r || !Number.isSafeInteger(r.rev) || (r.rev as number) < 1 || (r.rev === 1) !== (r.doc === null)) {
    console.error("explore_content failed", (error as { message?: string } | null)?.message ?? "bad_data");
    return null;
  }
  const rev = r.rev as number;
  return { rev, body: JSON.stringify(rev === 1 ? EXPLORE_EMPTY : r.doc) };
}

export function createExploreContent(deps: { rpc: Rpc; now: () => number }): () => Promise<Response> {
  let at = 0, memo: Promise<Content | null> | null = null;
  return async () => {
    if (!memo || deps.now() - at >= EXPLORE_MEMO_MS) {
      at = deps.now();
      memo = load(deps.rpc);
    }
    const mine = memo;
    const c = await mine;
    if (!c) {
      if (memo === mine) memo = null;
      const res = json(503, { error: "unavailable" });
      res.headers.set("cache-control", "no-store");
      return res;
    }
    return new Response(c.body, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${EXPLORE_CONTENT_SECONDS}`, etag: `"r${c.rev}"` },
    });
  };
}
