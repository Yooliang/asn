import { assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const PATH = "/link/internal";
const TARGET = "asn_relay_link_cmd_node";
const b64u = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const LOGIN = { authorization: `Bearer ${b64u({ alg: "HS256" })}.${b64u({ sub: USER })}.sig` };
const FRAME = { v: 1, op: "push", nodes: ["PC1"], frame: { v: 1, t: "cmd", kind: "presence_ask" } };
const ASKS = { node_setup_request: "asn_setup_request", node_update_request: "asn_update_request" };

type Setup = { on?: boolean; answer?: unknown; target?: unknown; internal?: () => Response };

async function ask(action: string, rpc: string, { on = true, answer = { ok: true, state: "pending" }, target = { node: "PC1", tenant: TENANT }, internal }: Setup = {}) {
  const pushed: unknown[] = [], bells: string[] = [], targets: unknown[] = [];
  const fake: EntryFake = {
    rpc: (fn, args) => {
      if (fn === TARGET) targets.push(args);
      return Promise.resolve({ data: fn === rpc ? answer : fn === TARGET ? target : null, error: null });
    },
    ring: (topic) => { bells.push(topic); return Promise.resolve(); },
    other: async (path, req) => {
      if (path === "/auth/v1/user") return Response.json({ id: USER, email: "a@example.com", user_metadata: {} });
      if (path !== PATH) return null;
      pushed.push(await req.json());
      return internal?.() ?? Response.json({ ok: true, delivered: 1 });
    },
    settle: true,
  };
  const vars = { [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://relay.test" + PATH };
  const warn = console.warn;
  console.warn = () => {};
  for (const [k, v] of Object.entries(vars)) on ? Deno.env.set(k, v) : Deno.env.delete(k);
  try {
    return { reply: await relayCall(fake, null, action, { node: "PC1" }, LOGIN), pushed, bells, targets };
  } finally {
    console.warn = warn;
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  }
}

for (const [action, rpc] of Object.entries(ASKS)) {
  Deno.test(`#8821 ${action}：收下請求就從連線叫那一台馬上回報在線，框裡只有種類，不敲門鈴；回應跟沒開連線一樣`, async () => {
    const r = await ask(action, rpc);
    assertEquals([r.reply.status, r.pushed, r.targets, r.bells], [200, [FRAME], [{ p_node: "PC1" }], []]);
    const again = await ask(action, rpc, { answer: { ok: true, already: true, state: "pending" } });
    assertEquals([again.reply.status, again.pushed], [200, [FRAME]], "上一筆還沒被領走，再按一次也叫");
    const off = await ask(action, rpc, { on: false });
    assertEquals([off.reply, off.pushed, off.targets], [r.reply, [], []]);
  });

  Deno.test(`#8821 ${action}：別人的設備、不在線、太頻繁都不叫；那台沒連著或送不到，請求照樣成立`, async () => {
    for (const error of ["not_found", "asn_offline", "rate_limited"]) {
      const r = await ask(action, rpc, { answer: { error } });
      assertEquals([r.reply.status === 200, r.reply.body.error, r.pushed, r.targets], [false, error, [], []]);
    }
    const closed = await ask(action, rpc, { target: null });
    assertEquals([closed.reply.status, closed.pushed], [200, []]);
    assertEquals((await ask(action, rpc, { internal: () => Response.json({ error: "x" }, { status: 503 }) })).reply.status, 200);
  });

  Deno.test(`#8823 ${action}：叫那一台沒送到就再叫一次，送到就不再叫`, async () => {
    const answers = [Response.json({ error: "x" }, { status: 503 }), Response.json({ ok: true, delivered: 1 })];
    assertEquals((await ask(action, rpc, { internal: () => answers.shift()! })).pushed, [FRAME, FRAME]);
    assertEquals((await ask(action, rpc, { internal: () => Response.json({ ok: true, delivered: 0 }) })).pushed, [FRAME, FRAME], "最多兩次");
  });
}
