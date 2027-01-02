import { optionalPartnerId } from "./partners.ts";
import { fail, type Json, type Reply, UUID_RE } from "./term_request.ts";
import { rpcCall } from "./rpc_call.ts";
import type { LinkRef } from "./link_push.ts";
import { deviceKeyTrusted } from "./device_trust.ts";

export type TermViewDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json | null; error: unknown }>;
  ring: (topic: string, payload?: Record<string, unknown>, ref?: LinkRef) => Promise<void>;
};

const PUB_RE = /^[A-Za-z0-9_-]{43}$/;
const D_SIG_RE = /^[A-Za-z0-9_-]{86,700}$/;
const T_SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const NODE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const WINDOW_MAX = 64;
export const STOP_REASONS = ["target_ended", "rejected", "viewer_gone", "failed", "mobile_off", "held_prompt", "busy", "input_off", "clock_off"];
export const WEB_ENDED = "web_ended";
export const VIEW_KNOCK: LinkRef = { cmd: "view_req" };

export async function knockViewTargets(ring: TermViewDeps["ring"], topics: readonly string[]): Promise<void> {
  for (const t of new Set(topics.filter((x) => typeof x === "string" && x.length > 0))) await ring(t, {}, VIEW_KNOCK);
}
const REPORT_STATES = ["watching", "paused", "ended"];
const SCOPES = ["view", "input"];

const call = rpcCall(fail, true);
const isReply = (x: { data: Json } | Reply): x is Reply => "status" in x;
export const VIEW_AHEAD_MAX_MS = 630_000;
const outOfTime = (expiresAt: string, nowMs = Date.now()) => Date.parse(expiresAt) <= nowMs || Date.parse(expiresAt) > nowMs + VIEW_AHEAD_MAX_MS;

export async function handleTermViewAction(deps: TermViewDeps, me: { id: string }, action: string, params: Json, signedUser: string | null): Promise<Reply> {
  const b = params ?? {};
  if (action === "term_view_pending") {
    const r = await call(deps, "asn_relay_term_view_pending", { p_node: me.id });
    if (isReply(r)) return r;
    const requests = await Promise.all((Array.isArray(r.data.requests) ? r.data.requests : []).map(async (q: Json) => (
      { ...q, from_signed: await deviceKeyTrusted(deps.rpc, me.id, q.from_node, q.from_pub) }
    )));
    return { status: 200, body: { requests, active: r.data.active ?? [] } };
  }
  if (action === "term_view_accept") {
    if (typeof b.id !== "string" || !UUID_RE.test(b.id) || typeof b.t_eph_pub !== "string" || !PUB_RE.test(b.t_eph_pub) || typeof b.t_sig !== "string" || !T_SIG_RE.test(b.t_sig)) return fail("bad_request");
    const r = await call(deps, "asn_relay_term_view_accept", { p_node: me.id, p_id: b.id, p_t_eph_pub: b.t_eph_pub, p_t_sig: b.t_sig });
    return isReply(r) ? r : { status: 200, body: { ok: true } };
  }
  if (action === "term_view_notice") {
    if (typeof b.id !== "string" || !UUID_RE.test(b.id)) return fail("bad_request");
    const r = await call(deps, "asn_relay_term_view_notice", { p_node: me.id, p_id: b.id });
    if (isReply(r)) return r;
    const topics = Array.isArray(r.data.bell_topics) ? r.data.bell_topics.filter((t: unknown) => typeof t === "string") : [];
    await Promise.all(topics.map((t: string) => deps.ring(t)));
    return { status: 200, body: { notify: r.data.notify } };   // 不是 sent，T 就不傳第一幅
  }
  if (action === "term_view_stop") {
    if (typeof b.id !== "string" || !UUID_RE.test(b.id) || !STOP_REASONS.includes(b.reason)) return fail("bad_request");
    const r = await call(deps, "asn_relay_term_view_stop", { p_node: me.id, p_id: b.id, p_reason: b.reason });
    return isReply(r) ? r : { status: 200, body: { ok: true } };
  }
  if (!signedUser) return fail("forbidden");
  if (action === "term_view_start") {
    const { id, to_node, window_name, d_eph_pub, d_sig, expires_at } = b;
    const scope = b.scope ?? "view";
    // 夥伴編號（選填）。視窗名仍必填：它簽在兩端的握手裡，資料庫會核對它就是那位夥伴目前的名字
    const partner = optionalPartnerId(b.partner_id);
    if (typeof id !== "string" || !UUID_RE.test(id) || typeof to_node !== "string" || !NODE_RE.test(to_node)
      || typeof window_name !== "string" || window_name.length < 1 || window_name.length > WINDOW_MAX
      || typeof d_eph_pub !== "string" || !PUB_RE.test(d_eph_pub) || typeof d_sig !== "string" || !D_SIG_RE.test(d_sig)
      || typeof expires_at !== "string" || !Number.isFinite(Date.parse(expires_at)) || !SCOPES.includes(scope) || partner === false) return fail("bad_request");
    const extra = partner ? { p_scope: scope, p_partner_id: partner } : scope === "view" ? {} : { p_scope: scope };
    const r = await call(deps, "asn_relay_term_view_start", { p_actor: me.id, p_signed_user: signedUser, p_id: id, p_to_node: to_node, p_window_name: window_name, p_d_eph_pub: d_eph_pub, p_d_sig: d_sig, p_expires_at: expires_at, ...extra });
    if (isReply(r)) return r.body.error === "bad_request" && outOfTime(expires_at) ? fail("clock_off") : r;
    if (typeof r.data.bell_topic === "string") await knockViewTargets(deps.ring, [r.data.bell_topic]);
    const to_signed = await deviceKeyTrusted(deps.rpc, me.id, to_node, r.data.to_pub);
    return { status: 200, body: { id: r.data.id, topic: r.data.topic, to_pub: r.data.to_pub, to_signed } };
  }
  if (action === "term_view_report") {
    if (typeof b.id !== "string" || !UUID_RE.test(b.id) || (b.state != null && !REPORT_STATES.includes(b.state))) return fail("bad_request");
    const r = await call(deps, "asn_relay_term_view_report", { p_actor: me.id, p_signed_user: signedUser, p_id: b.id, p_state: b.state ?? null });
    if (isReply(r)) return r;
    await knockViewTargets(deps.ring, Array.isArray(r.data.view_topics) ? r.data.view_topics : []);
    return { status: 200, body: { status: r.data.status, end_reason: r.data.end_reason ?? null, t_eph_pub: r.data.t_eph_pub ?? null, t_sig: r.data.t_sig ?? null, expires_s: r.data.expires_s ?? null } };
  }
  return { status: 404, body: { error: "not_found" } };
}

export const TERM_VIEW_ACTIONS = new Set(["term_view_start", "term_view_report", "term_view_pending", "term_view_accept", "term_view_notice", "term_view_stop"]);
export const TERM_VIEW_SIGNED_ACTIONS = new Set(["term_view_start", "term_view_report"]);
