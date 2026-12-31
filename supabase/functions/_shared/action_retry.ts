import table from "./action_retry.json" with { type: "json" };
import { num } from "./rooms.ts";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

export type RetryRule = "可重送" | "帶鍵才可重送" | "不重送";

export const RETRY_SAFE_ACTIONS: ReadonlySet<string> = new Set(table.safe);
export const RETRY_UNLESS: Readonly<Record<string, readonly string[]>> = table.unless;
export const RETRY_KEY_OF: Readonly<Record<string, string>> = table.keyed;

export function retryRuleOf(action: string): RetryRule | null {
  if (!WEB_ALLOWED_ACTIONS.has(action) && !WEB_DENIED_ACTIONS.has(action)) return null;
  if (RETRY_SAFE_ACTIONS.has(action)) return "可重送";
  return Object.hasOwn(RETRY_KEY_OF, action) ? "帶鍵才可重送" : "不重送";
}

export function canResend(action: string, body: unknown): boolean {
  const rule = retryRuleOf(action);
  if (rule === "可重送") return !(RETRY_UNLESS[action] ?? []).some((k) => ((body as Record<string, unknown> | null)?.[k] ?? null) !== null);
  if (rule !== "帶鍵才可重送") return false;
  const key = (body as Record<string, unknown> | null)?.[RETRY_KEY_OF[action]];
  if (action === "room_read") return num(key) !== null;
  return typeof key === "number" || (typeof key === "string" && key.length > 0);
}
