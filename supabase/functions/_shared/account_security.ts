import START from "./account_security_start.json" with { type: "json" };

export const ACCOUNT_SECURITY_START = Object.freeze({ ...START });

export type AccountSecurity = Record<keyof typeof ACCOUNT_SECURITY_START, boolean>;

const KEYS = Object.keys(ACCOUNT_SECURITY_START) as (keyof typeof ACCOUNT_SECURITY_START)[];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function securityPatch(v: unknown): Partial<AccountSecurity> | null {
  if (!isObject(v)) return null;
  const entries = Object.entries(v);
  if (!entries.length || entries.some(([k, x]) => !(KEYS as string[]).includes(k) || typeof x !== "boolean")) return null;
  return Object.fromEntries(entries) as Partial<AccountSecurity>;
}

export function accountSecurity(stored: unknown): AccountSecurity | null {
  if (!isObject(stored)) return null;
  return Object.fromEntries(KEYS.map((k) => [k, typeof stored[k] === "boolean" ? stored[k] : ACCOUNT_SECURITY_START[k]])) as AccountSecurity;
}
