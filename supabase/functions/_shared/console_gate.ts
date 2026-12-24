import type { AuthUser } from "./account.ts";
import { withProblems } from "./console_explore.ts";
import { liffOrigins } from "./liff_login.ts";
import { signedUserId } from "./owner_sign.ts";
import { rpcCall } from "./rpc_call.ts";
import { parseOrigins, webOrigins, webPreflight, withWebCors } from "./web_session.ts";

export const CONSOLE_ACTION = "console";
export const CONSOLE_REFUSED = { error: "no_permission", message: "沒有權限" };
export const CONSOLE_BODY_MAX = 200_000;

type Reply = { status: number; body: unknown };
type Env = (k: string) => string | undefined;

export interface ConsoleDeps {
  origins: readonly string[];
  verifyJwt: (token: string) => Promise<AuthUser | null>;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  before?: Readonly<Record<string, (args: unknown, record: (args: unknown) => Promise<Reply>) => Promise<Reply>>>;
}

export function consoleOrigins(env: Env): string[] {
  const others = [...webOrigins(env), ...liffOrigins(env)];
  return parseOrigins(env("ASN_CONSOLE_ORIGINS")).filter((o) => !others.includes(o));
}

const refused: Reply = { status: 403, body: CONSOLE_REFUSED };
const failCode = (code: string): Reply =>
  code === "no_permission" ? refused : code === "internal" || !/^[a-z][a-z0-9_]{0,59}$/.test(code) ? { status: 500, body: { error: "internal" } } : { status: 400, body: { error: code } };
const call = rpcCall(failCode, true, true);

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text().catch(() => "");
  if (text.length > CONSOLE_BODY_MAX) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

async function answer(deps: ConsoleDeps, req: Request): Promise<Reply> {
  const origin = req.headers.get("origin");
  if (!origin || !deps.origins.includes(origin)) return refused;
  if (req.method !== "POST") return { status: 405, body: { error: "method_not_allowed" } };
  const user = await signedUserId(deps.verifyJwt, req.headers.get("x-asn-user"));
  if (!user) return refused;
  const body = await readBody(req);
  const ask = async (action: string, args: unknown): Promise<Reply> => {
    const r = await call(deps, "asn_relay_console", { p_user: user, p_action: action, p_args: args });
    return "status" in r ? r : { status: 200, body: withProblems(action, r.data) };
  };
  const action = typeof body?.do === "string" ? body.do : "", args = body?.args ?? {};
  const before = deps.before && Object.hasOwn(deps.before, action) ? deps.before[action] : null;
  if (!before) return await ask(action, args);
  const me = await ask("me", {});
  if (me.status !== 200) return me;
  const can = (me.body as { result?: { actions?: unknown } }).result?.actions;
  return Array.isArray(can) && can.includes(action) ? await before(args, (a) => ask(action, a)) : refused;
}

export async function handleConsole(deps: ConsoleDeps, req: Request): Promise<Response> {
  const preflight = webPreflight(deps.origins, req);
  if (preflight) return preflight;
  const { status, body } = await answer(deps, req);
  return withWebCors(deps.origins, req, Response.json(body, { status, headers: { "cache-control": "no-store" } }));
}
