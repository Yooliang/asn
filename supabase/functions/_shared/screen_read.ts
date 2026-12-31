import { parseReading } from "./perm_request.ts";
import { rpcCall } from "./rpc_call.ts";
import { fail, HASH_RE, type Json, type Reply, UUID_RE } from "./term_request.ts";

export type ScreenReadDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json | null; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>) => Promise<void>;
};
export type AskedScreen = { text: string; options: { n: number; label: string }[]; lang: string };

export const SCREEN_TEXT_MAX = 8000;
const LABEL_MAX = 220;
const OPTIONS_MAX = 9;
const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
const storable = (s: string) => !s.includes("\0") && s.isWellFormed();
const BELL = { kind: "screen_read" };

export function parseAskedScreen(v: Json): AskedScreen | null {
  if (!v || typeof v !== "object" || typeof v.text !== "string" || v.text.trim() === "" || v.text.length > SCREEN_TEXT_MAX || !storable(v.text)) return null;
  if (typeof v.lang !== "string" || !LANG_RE.test(v.lang) || !Array.isArray(v.options) || v.options.length === 0 || v.options.length > OPTIONS_MAX) return null;
  const options: AskedScreen["options"] = [];
  for (const o of v.options) {
    if (!Number.isInteger(o?.n) || o.n < 1 || o.n > 9 || options.some((x) => x.n === o.n)) return null;
    if (typeof o.label !== "string" || o.label.trim() === "" || o.label.length > LABEL_MAX || !storable(o.label)) return null;
    options.push({ n: o.n, label: o.label });
  }
  return { text: v.text, options, lang: v.lang };
}

const call = rpcCall(fail, true, true);
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;
const ring = async (deps: ScreenReadDeps, topic: unknown) => {
  if (typeof topic === "string") await deps.ring(topic, BELL);
};

export async function handleScreenReadAction(deps: ScreenReadDeps, me: { id: string }, action: string, params: Json): Promise<Reply> {
  const id = typeof params?.id === "string" && UUID_RE.test(params.id) ? params.id : null;
  if (action === "screen_read_ask") {
    const screen = parseAskedScreen(params?.screen);
    if (!screen || typeof params?.hash !== "string" || !HASH_RE.test(params.hash)) return fail("bad_request");
    const r = await call(deps, "asn_relay_screen_read_ask", { p_node: me.id, p_hash: params.hash, p_screen: screen });
    if (isReply(r)) return r;
    if (r.data.nobody === true || typeof r.data.id !== "string") return { status: 200, body: { ok: true, nobody: true } };
    await ring(deps, r.data.bell_topic);
    return { status: 200, body: { ok: true, id: r.data.id } };
  }
  if (action === "screen_read_take") {
    const r = await call(deps, "asn_relay_screen_read_take", { p_node: me.id });
    return isReply(r) ? r : { status: 200, body: { ok: true, asks: r.data.asks ?? [] } };
  }
  if (!id) return fail("bad_request");
  if (action === "screen_read_answer") {
    const reading = params.reading === null ? null : parseReading(params.reading);
    if (params.reading !== null && !reading) return fail("bad_request");
    const r = await call(deps, "asn_relay_screen_read_answer", { p_node: me.id, p_id: id, p_reading: reading });
    if (isReply(r)) return r;
    await ring(deps, r.data.bell_topic);
    return { status: 200, body: { ok: true } };
  }
  const r = await call(deps, "asn_relay_screen_read_get", { p_node: me.id, p_id: id });
  return isReply(r) ? r : { status: 200, body: { ok: true, status: r.data.status, ...(r.data.status === "ready" ? { hash: r.data.hash, reading: r.data.reading } : {}) } };
}

export const SCREEN_READ_ACTIONS = new Set(["screen_read_ask", "screen_read_take", "screen_read_answer", "screen_read_get"]);
