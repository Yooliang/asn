import { assertEquals } from "jsr:@std/assert@1";
import { type AccountDeps, handleAccountAction } from "./account.ts";
import { parseNodeCaps } from "./asn_presence.ts";

const UID = "3f2b7c1e-9a41-4c1b-8d52-0a6f6c7e1b10";
const JWT = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXNpZ25hdHVyZQ";

function fake(reply: unknown) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: AccountDeps = {
    verifyJwt: async (t) => (t === JWT ? { id: UID, email: null, name: null } : null),
    rpc: async (fn, args) => { calls.push({ fn, args }); return { data: reply, error: null }; },
    sha256Hex: async (s) => s,
    newSecrets: () => ({ key: "k", bellTopic: "t" }),
  };
  const ask = (body: Record<string, unknown>, auth: string | null = `Bearer ${JWT}`) => handleAccountAction(deps, "node_setup_request", auth, null, body);
  return { ask, calls };
}
const ASK = { node: "PC", kind: "pi", mode: "login_window" };

Deno.test("#6602 node_setup_request：開登入視窗帶 pi 與模式轉給資料庫；要登入憑證", async () => {
  const f = fake({ ok: true, already: false, state: "pending" });
  assertEquals(await f.ask(ASK), { status: 200, body: { ok: true, already: false, state: "pending" }, asked: "PC" });
  assertEquals(f.calls, [{ fn: "asn_setup_request", args: { p_user: UID, p_node: "PC", p_kind: "pi", p_payload: null, p_sig: null, p_p_node: null, p_mode: "login_window" } }]);
  const g = fake({});
  assertEquals((await g.ask(ASK, null)).status, 401);
  assertEquals(g.calls.length, 0);
});

Deno.test("#6602 node_setup_request：pi 與登入視窗要成對，不成對不打資料庫", async () => {
  for (const bad of [{ ...ASK, kind: "claude" }, { node: "PC", mode: "login_window" }, { ...ASK, mode: "install" }, { node: "PC", kind: "pi" }, { ...ASK, mode: "relogin" }]) {
    const f = fake({});
    assertEquals((await f.ask(bad)).status, 400, JSON.stringify(bad));
    assertEquals(f.calls.length, 0);
  }
});

Deno.test("#6602 node_setup_request：那台開不了回 409 與專用代碼；進行中的回應帶模式", async () => {
  assertEquals(await fake({ error: "login_window_unavailable" }).ask(ASK), { status: 409, body: { error: "login_window_unavailable" } });
  assertEquals((await fake({ ok: true, already: true, state: "taken", kind: "pi", mode: "login_window" }).ask(ASK)).body, { ok: true, already: true, state: "taken", kind: "pi", mode: "login_window" });
});

Deno.test("#6602 在線回報的能力收 login_window", () => {
  assertEquals(parseNodeCaps({ login_window: 1, evil: 1 }), { login_window: 1 });
});
