import { NODE_ID_RE } from "./id_format.ts";
import { pushLink } from "./link_internal.ts";
import { type CommandDeps, cmdFrame, LINK_FRAME_MAX } from "./link_push.ts";
import { PARTNER_ID_RE } from "./partner_name.ts";
import { webPinOn } from "./web_pin.ts";

export const DOING_ACTIONS: ReadonlySet<string> = new Set(["doing_watch", "doing_tell"]);
export const DOING_RUNS_MAX = 20;

type Row = Record<string, unknown>;
type Reply = { status: number; body: Row };
const BAD: Reply = { status: 400, body: { error: "bad_request" } };

const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const isNode = (v: unknown): v is string => typeof v === "string" && NODE_ID_RE.test(v);
const isRuns = (v: unknown): v is Row[] => Array.isArray(v) && v.length <= DOING_RUNS_MAX && v.every(isRow);

export async function handleDoingAction(deps: CommandDeps, me: string, action: string, body: unknown): Promise<Reply> {
  if (!isRow(body) || typeof body.partner !== "string" || !PARTNER_ID_RE.test(body.partner)) return BAD;
  const { partner } = body;
  const watch = action === "doing_watch";
  const other = watch ? body.node : body.to;
  if (!isNode(other) || (!watch && !isRuns(body.runs))) return BAD;
  const frame = watch
    ? { ...cmdFrame("doing_ask"), partner, to: me, fresh: body.fresh === true }
    : { v: 1 as const, t: "doing", node: me, partner, all: body.all === true, runs: body.runs };
  if (new TextEncoder().encode(JSON.stringify(frame)).length > LINK_FRAME_MAX) return BAD;
  const [host, viewer] = watch ? [other, me] : [me, other];
  const { data, error } = await deps.rpc("asn_relay_doing_link", { p_host: host, p_viewer: viewer, p_partner: partner, ...(webPinOn(deps.link.env) ? { p_pin: true } : {}) });
  if (error) {
    console.error("partner doing check failed");
    return { status: 500, body: { error: "internal" } };
  }
  const tenant = (data as { tenant?: string } | null)?.tenant;
  if (!tenant) return { status: 404, body: { error: "not_found" } };
  return { status: 200, body: { reached: await pushLink(deps.link, tenant, [other], frame) > 0 } };
}
