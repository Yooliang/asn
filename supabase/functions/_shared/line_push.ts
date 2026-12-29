import { rpcMissing } from "./account_me.ts";
import { liffRoomUrl } from "./groups.ts";
import type { Json } from "./term_request.ts";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<{ data: Json | null; error: unknown }>;

export const LINE_PUSH_API = "https://api.line.me/v2/bot/message/push";
export const LINE_PUSH_TOKEN_ENV = "ASN_LINE_PUSH_TOKEN";
export const LINE_PUSH_TEXT = "ASN 有新回覆";
export const LINE_PUSH_DAY_MAX = 5;
export const LINE_PUSH_TIMEOUT_MS = 5000;
export const LINE_PUSH_READ_WAIT_MS = 10_000;

export type LinePushResult = { result: "sent" | "failed" | "quota"; error: string | null };
export type LinePushDeps = {
  rpc: Rpc;
  token: string;
  roomUrl: (room: string) => string | null;
  fetchFn?: typeof fetch;
  log?: (...a: unknown[]) => void;
  wait?: (ms: number) => Promise<void>;
  afterQuotaNotice?: (notice: Json) => Promise<void>;
};

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export function linePushDeps(env: (k: string) => string | undefined, rpc: Rpc, fetchFn?: typeof fetch, afterQuotaNotice?: (notice: Json) => Promise<void>): LinePushDeps | null {
  const token = (env(LINE_PUSH_TOKEN_ENV) ?? "").trim();
  const roomUrl = liffRoomUrl(env);
  return token && roomUrl ? { rpc, token, roomUrl, fetchFn, afterQuotaNotice } : null;
}

type QuotaGate = { paused: boolean; limited: boolean };

async function quotaGate(deps: LinePushDeps, log: (...a: unknown[]) => void, room: string): Promise<QuotaGate> {
  const { data, error } = await deps.rpc("asn_relay_line_push_gate", {});
  if (error) {
    if (!rpcMissing(error)) log("line_push gate", "rpc_error", room);
    return { paused: false, limited: false };
  }
  return { paused: data?.try_now === false, limited: data?.limited === true };
}

async function quotaMark(deps: LinePushDeps, log: (...a: unknown[]) => void, room: string, state: "hit" | "paused" | "clear"): Promise<void> {
  const { data, error } = await deps.rpc("asn_relay_line_push_quota", { p_room: room, p_state: state });
  if (error || data?.error) {
    if (!error || !rpcMissing(error)) log("line_push quota", error ? "rpc_error" : data?.error, room);
    return;
  }
  if (data?.notify === "sent") {
    if (deps.afterQuotaNotice) await deps.afterQuotaNotice(data);
  } else if (data?.notify !== "skipped") {
    log("line_push quota notice", String(data?.notify ?? "no_reply"), room);
  }
}

export const linePushText = (url: string) => `${LINE_PUSH_TEXT}\n${url}`;

async function sendOne(deps: LinePushDeps, to: string, url: string): Promise<LinePushResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(LINE_PUSH_API, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${deps.token}` },
      body: JSON.stringify({ to, messages: [{ type: "text", text: linePushText(url) }] }),
      signal: AbortSignal.timeout(LINE_PUSH_TIMEOUT_MS),
    });
  } catch {
    return { result: "failed", error: "network" };
  }
  if (res.ok) return { result: "sent", error: null };
  const body = await res.json().catch(() => null);
  const message = typeof body?.message === "string" ? body.message : "";
  if (res.status === 429 && /monthly limit/i.test(message)) return { result: "quota", error: "monthly_limit" };
  return { result: "failed", error: `http_${res.status}` };
}

export async function linePushAfterPost(deps: LinePushDeps | null, room: string, seq: number | null): Promise<number> {
  if (!deps) return 0;
  const log = deps.log ?? console.warn;
  const url = deps.roomUrl(room);
  if (!url || (seq !== null && (!Number.isInteger(seq) || seq < 1))) return 0;
  await (deps.wait ?? sleep)(LINE_PUSH_READ_WAIT_MS);
  const { data, error } = await deps.rpc("asn_relay_line_push_claim", { p_room: room, p_seq: seq, p_day_max: LINE_PUSH_DAY_MAX });
  if (error || !Array.isArray(data?.targets)) {
    log("line_push claim", error ? (rpcMissing(error) ? "rpc_missing" : "rpc_error") : (data?.error ?? "bad_reply"), room);
    return 0;
  }
  let sent = 0;
  const targets = data.targets.filter((t: Json) => typeof t?.id === "number" && typeof t?.to === "string");
  const gate: QuotaGate = targets.length ? await quotaGate(deps, log, room) : { paused: false, limited: false };
  if (gate.paused) log("line_push paused", targets.length, room);
  let quota = gate.paused;
  let hit = false;
  for (const t of targets) {
    const r: LinePushResult = quota ? { result: "quota", error: "monthly_limit" } : await sendOne(deps, t.to, url);
    if (r.result === "sent") sent++;
    if (r.result === "quota" && !quota) hit = true;
    if (r.result === "quota") quota = true;
    if (r.result !== "sent" && !gate.paused) log("line_push send", r.error, room);
    const done = await deps.rpc("asn_relay_line_push_result", { p_id: t.id, p_result: r.result, p_error: r.error });
    if (done.error || done.data?.error) log("line_push result", done.error ? "rpc_error" : done.data?.error, room);
  }
  if (hit) await quotaMark(deps, log, room, "hit");
  else if (gate.paused) await quotaMark(deps, log, room, "paused");
  else if (gate.limited && sent > 0) await quotaMark(deps, log, room, "clear");
  return sent;
}
