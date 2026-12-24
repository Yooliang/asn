import { NO_NETWORK } from "./console_explore.ts";
import { publishProblems } from "./explore_rules.mjs";

export const PUBLISH_ACTION = "explore_publish";
export const CHECK_ACTION = "explore_check";

type Failed = { status: number; body: unknown };
type Run = (action: string, args: unknown) => Promise<{ data: unknown } | Failed>;
type Draft = { doc: unknown; digest: string; unmarked: string[]; no_network?: string[] };

const problemsOf = (d: Draft): string[] => [...publishProblems(d.doc), ...d.unmarked.map((key) => `products（${key}）：有分潤代號，卻沒有標「有分潤」`), ...(d.no_network ?? []).map((key) => `products（${key}）：${NO_NETWORK}`)];
const draftOf = (data: unknown): Draft => (data as { result: Draft }).result;

export async function runChecked(run: Run, action: string, args: unknown): Promise<{ data: unknown } | Failed> {
  if (action !== PUBLISH_ACTION && action !== CHECK_ACTION) return await run(action, args);
  const got = await run(CHECK_ACTION, {});
  if ("status" in got) return got;
  const draft = draftOf(got.data), problems = problemsOf(draft);
  if (action === CHECK_ACTION) return { data: { ...(got.data as object), result: { ...draft, problems } } };
  const seen = args as { live_rev?: unknown; digest?: unknown } | null;
  if (problems.length) return { status: 400, body: { error: "has_problems", problems } };
  return await run(PUBLISH_ACTION, { live_rev: seen?.live_rev, digest: seen?.digest, checked: draft.digest });
}
