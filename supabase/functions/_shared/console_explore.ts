import { itemProblems, itemState } from "./explore_rules.mjs";

type Entry = { item: Record<string, unknown>; status: string; affiliate_network?: unknown };

export const NO_NETWORK = "標了有分潤，還沒選分潤平台";
const networkProblems = (kind: string, e: Entry) => (kind === "products" && e.item.affiliate === true && (e.affiliate_network ?? "none") === "none" ? [NO_NETWORK] : []);
type Answer = { kind?: string; cats?: { news: unknown[]; products: unknown[] }; entries?: Entry[] };

export const withProblems = (action: unknown, data: unknown, now = Date.now()): unknown => {
  const result = (data as { result?: Answer } | null)?.result;
  if (typeof action !== "string" || !action.startsWith("explore_") || !result?.kind || !Array.isArray(result.entries)) return data;
  const entries = result.entries.map((e) => ({
    ...e,
    state: itemState(e.status, e.item, now),
    problems: [...itemProblems(result.kind, e.item, result.cats), ...networkProblems(result.kind as string, e)],
  }));
  return { ...(data as object), result: { ...result, entries } };
};
