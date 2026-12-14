import { fail, type Json, type Reply } from "./term_request.ts";

export type DevicePairDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json | null; error: unknown }>;
  ring: (topic: string) => Promise<void>;
};

const PUB_RE = /^[A-Za-z0-9_-]{43}$/;
const NODE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FP_RE = /^[0-9a-f]{16,32}$/;
const ALERT_KINDS = ["first", "changed"];
const PLATFORMS = ["desktop", "android"];

const EXTRA_STATUS: Record<string, Reply> = {
  sign_required: { status: 409, body: { error: "sign_required", detail: "這台的設備金鑰要登入帳號後才能更換" } },
};

async function call(deps: DevicePairDeps, fn: string, args: Record<string, unknown>): Promise<{ data: Json } | Reply> {
  const { data, error } = await deps.rpc(fn, args);
  if (error) {
    console.error(fn, error);
    return fail("internal");
  }
  if (data && typeof data === "object" && !Array.isArray(data) && typeof (data as Json).error === "string") {
    return EXTRA_STATUS[(data as Json).error] ?? fail((data as Json).error);
  }
  return { data: data ?? {} };
}
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;

async function ringAll(deps: DevicePairDeps, topics: unknown) {
  const list = Array.isArray(topics) ? topics.filter((t: unknown) => typeof t === "string") : [];
  await Promise.all(list.map((t: string) => deps.ring(t)));
}

export async function handleDevicePairAction(deps: DevicePairDeps, me: { id: string }, action: string, params: Json, signedUser: string | null): Promise<Reply> {
  const b = params ?? {};
  if (action === "device_key_publish") {
    if (typeof b.sign_pub !== "string" || !PUB_RE.test(b.sign_pub)) return fail("bad_request");
    if (b.platform !== undefined && b.platform !== null && !PLATFORMS.includes(b.platform)) return fail("bad_request");
    const platform = typeof b.platform === "string" ? b.platform : null;
    const base: Record<string, unknown> = { p_node: me.id, p_sign_pub: b.sign_pub };
    const r = signedUser
      ? await call(deps, "asn_relay_device_key_publish_signed", { ...base, p_platform: platform, p_signed_user: signedUser })
      : await call(deps, "asn_relay_device_key_publish", platform ? { ...base, p_platform: platform } : base);
    if (isReply(r)) return r;
    await ringAll(deps, r.data.bell_topics);
    return { status: 200, body: { ok: true } };
  }
  if (action === "device_key_alert") {
    if (typeof b.peer !== "string" || !NODE_RE.test(b.peer) || !ALERT_KINDS.includes(b.kind) || typeof b.fp !== "string" || !FP_RE.test(b.fp)) return fail("bad_request");
    const r = await call(deps, "asn_relay_device_key_alert", { p_node: me.id, p_peer: b.peer, p_kind: b.kind, p_fp: b.fp });
    if (isReply(r)) return r;
    await ringAll(deps, r.data.bell_topics);
    return { status: 200, body: { notify: r.data.notify } };
  }
  return { status: 404, body: { error: "not_found" } };
}

export const DEVICE_PAIR_ACTIONS = new Set(["device_key_publish", "device_key_alert"]);
export const DEVICE_PAIR_SIGNABLE_ACTIONS = new Set<string>(["device_key_publish"]);
