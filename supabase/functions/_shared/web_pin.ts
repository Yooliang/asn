import type { DropLink } from "./account.ts";
import { rpcMissing } from "./account_me.ts";
import { parseClientId } from "./send_client_id.ts";

export const WEB_PIN_DIGITS = 6;
export const WEB_PIN_ROUNDS = 100_000;
export const WEB_PIN_REQUIRED = "web_pin";
export const WEB_PIN_ACTIONS: ReadonlySet<string> = new Set(["web_pin_set", "web_pin_open", "web_lock"]);
export const WEB_LOCKED_ALLOWED: ReadonlySet<string> = new Set([...WEB_PIN_ACTIONS, "web_logout"]);

const PIN = /^[0-9]{6}$/;

export const webPinOn = (env: (k: string) => string | undefined): boolean => (env("ASN_WEB_PIN") ?? "").trim() === "1";

export function weakPin(pin: string): boolean {
  const step = pin.charCodeAt(1) - pin.charCodeAt(0);
  return Math.abs(step) <= 1 && [...pin].every((c, i) => i === 0 || c.charCodeAt(0) - pin.charCodeAt(i - 1) === step);
}

export const pinText = (v: unknown): string | null => (typeof v === "string" && PIN.test(v) ? v : null);

export async function pinHash(userId: string, pin: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode("asn-web-pin:" + userId.toLowerCase()), iterations: WEB_PIN_ROUNDS }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function pinNeeded(d: Record<string, unknown>): Record<string, unknown> | null {
  if (d.pin !== "create" && d.pin !== "enter" && d.pin !== "wait") return null;
  return { pin: d.pin, digits: WEB_PIN_DIGITS, ...(typeof d.seconds === "number" ? { seconds: d.seconds } : {}) };
}

type Reply = { status: number; body: Record<string, unknown>; bellTopics: string[]; dropLink?: DropLink; told?: unknown; viewTopics?: string[] };
type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

const STATUS: Readonly<Record<string, number>> = { bad_request: 400, pin_weak: 400, not_owner: 403, pin_wrong: 403, not_found: 404, no_pin: 409, pin_exists: 409, pin_free: 409, pin_stale: 409, pin_wait: 429 };
const fail = (error: string, extra: Record<string, unknown> = {}): Reply => ({ status: STATUS[error] ?? 500, body: { error: error in STATUS ? error : "internal", ...extra }, bellTopics: [] });

async function run(rpc: Rpc, fn: string, args: Record<string, unknown>, before?: Record<string, unknown>): Promise<Reply> {
  let { data, error } = await rpc(fn, args);
  if (error && before && rpcMissing(error)) ({ data, error } = await rpc(fn, before));
  const d = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  if (error || !d) {
    const code = (error as { code?: unknown } | null)?.code;
    console.error(fn, typeof code === "string" ? code : "error");
    return fail("internal");
  }
  if (typeof d.error === "string") {
    return fail(d.error, { ...(typeof d.left === "number" ? { left: d.left } : {}), ...(typeof d.seconds === "number" ? { seconds: d.seconds } : {}) });
  }
  const need = pinNeeded(d);
  const nodes = Array.isArray(d.nodes) ? d.nodes.filter((n): n is string => typeof n === "string") : [];
  const views = Array.isArray(d.view_topics) ? d.view_topics.filter((t): t is string => typeof t === "string" && t.length > 0) : [];
  return { status: 200, body: { ...need, ok: true }, bellTopics: [], ...(nodes.length > 0 ? { dropLink: { nodes } } : {}), ...(views.length > 0 ? { viewTopics: views } : {}), ...(d.notice ? { told: d.notice } : {}) };
}

const MESSAGE: Readonly<Record<string, string>> = {
  bad_request: "PIN 要是 6 位數字。", pin_weak: "這組太好猜，換一組，不要全部一樣或照順序。", not_owner: "這台設備不能設這個帳號的 PIN，請重新登入 ASN 再試。", pin_free: "用 LINE 登入的帳號不用設 PIN。",
};

const field = (body: unknown, k: string): unknown => (body && typeof body === "object" ? (body as Record<string, unknown>)[k] : undefined);

export async function handleWebPinAction(rpc: Rpc, action: string, who: { userId: string; sessionId: string }, body: unknown): Promise<Reply> {
  const base = { p_user: who.userId, p_session: who.sessionId };
  if (action === "web_lock") return await run(rpc, "asn_relay_web_pin", { ...base, p_op: "lock" });
  const pin = pinText(field(body, "pin"));
  const given = field(body, "old");
  const old = given === undefined || given === null ? null : pinText(given);
  if (!pin || (given !== undefined && given !== null && !old)) return fail("bad_request");
  if (action === "web_pin_open") return await run(rpc, "asn_relay_web_pin", { ...base, p_op: "open", p_hash: await pinHash(who.userId, pin) });
  const forgot = field(body, "forgot") === true;
  if (forgot && old) return fail("bad_request");
  if (weakPin(pin)) return fail("pin_weak");
  const args = { ...base, p_hash: await pinHash(who.userId, pin), ...(forgot ? { p_op: "forgot" } : { p_op: "set", p_old: old ? await pinHash(who.userId, old) : null }) };
  const key = parseClientId(field(body, "client_id"));
  return await run(rpc, "asn_relay_web_pin", { ...args, ...(key.ok && key.id ? { p_key: key.id } : {}) }, args);
}

export async function handleDeviceWebPin(rpc: Rpc, actor: string, userId: string, body: unknown): Promise<Reply> {
  const pin = pinText(field(body, "pin"));
  const r = !pin ? fail("bad_request") : weakPin(pin) ? fail("pin_weak") : await run(rpc, "asn_relay_device_web_pin_set", { p_user: userId, p_actor: actor, p_hash: await pinHash(userId, pin) });
  return r.status === 200 ? r : { ...r, body: { ...r.body, message: MESSAGE[String(r.body.error)] ?? "後台出了問題，請稍後再試。" } };
}
