import { itemProblems, itemState } from "./explore_rules.mjs";

type Entry = { item: Record<string, unknown>; status: string };
type Answer = { kind?: string; cats?: { news: unknown[]; products: unknown[] }; entries?: Entry[] };

export const withProblems = (action: unknown, data: unknown, now = Date.now()): unknown => {
  const result = (data as { result?: Answer } | null)?.result;
  if (typeof action !== "string" || !action.startsWith("explore_") || !result?.kind || !Array.isArray(result.entries)) return data;
  const entries = result.entries.map((e) => ({ ...e, state: itemState(e.status, e.item, now), problems: itemProblems(result.kind, e.item, result.cats) }));
  return { ...(data as object), result: { ...result, entries } };
};
