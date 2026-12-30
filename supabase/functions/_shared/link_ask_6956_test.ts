import { assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";

const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const WHO = { tenant: TENANT, node: "PHONE" };
const PATH = "/link/internal";
const LIST = "asn_relay_acct_list";
const TARGET = "asn_relay_link_cmd_node";
const REPORT = { node: "PC1", accounts: [{ vendor: "claude", email: "a@x.test", plan: "", current: true }], reported_at: "2026-12-24T01:00:00+00:00", asn_online: true };
const FRAME = { v: 1, op: "push", nodes: ["PC1"], frame: { v: 1, t: "cmd", kind: "acct_ask" } };

type Setup = { on?: boolean; list?: unknown; target?: unknown; delivered?: number; status?: number };

async function ask(body: Record<string, unknown>, { on = true, list = REPORT, target = { node: "PC1", tenant: TENANT }, delivered = 1, status = 200 }: Setup = {}) {
  const rpcs: string[] = [], pushed: unknown[] = [], bells: string[] = [];
  const fake: EntryFake = {
    rpc: (fn, args) => {
      rpcs.push(fn);
      if (fn === TARGET) assertEquals(args, { p_node: "PC1" });
      return Promise.resolve({ data: fn === LIST ? list : fn === TARGET ? target : null, error: null });
    },
    ring: (topic) => { bells.push(topic); return Promise.resolve(); },
    other: async (path, req) => {
      if (path !== PATH) return null;
      pushed.push(await req.json());
      return Response.json({ ok: true, delivered }, { status });
    },
  };
  const vars = { [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://relay.test" + PATH };
  const warn = console.warn;
  console.warn = () => {};
  for (const [k, v] of Object.entries(vars)) on ? Deno.env.set(k, v) : Deno.env.delete(k);
  try {
    const reply = await relayCall(fake, WHO, "acct_list", body);
    return { reply, pushed, bells, asked: rpcs.includes(TARGET), rpcs };
  } finally {
    console.warn = warn;
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  }
}

Deno.test("#6956 整支進入點：當場問就叫那一台回報一次，框裡只有種類，不敲門鈴；回應是手上那份清單加有沒有問到", async () => {
  const r = await ask({ node: "PC1", ask: true });
  assertEquals([r.reply.status, r.reply.body, r.pushed, r.bells], [200, { ...REPORT, asked: true }, [FRAME], []]);
});

Deno.test("#6956 那台沒連著、或常駐層送不到：照樣回清單，說沒有問到", async () => {
  for (const setup of [{ delivered: 0 }, { status: 503 }]) {
    const r = await ask({ node: "PC1", ask: true }, setup);
    assertEquals([r.reply.status, r.reply.body, r.pushed], [200, { ...REPORT, asked: false }, [FRAME]], JSON.stringify(setup));
  }
});

Deno.test("#6956 不是同帳號的設備、或沒有資格看：跟讀清單同一個拒絕，不查、不推", async () => {
  for (const [error, status] of [["forbidden", 403], ["not_found", 404]] as const) {
    const r = await ask({ node: "PC1", ask: true }, { list: { error } });
    assertEquals([r.reply.status, r.reply.body.error, r.asked, r.pushed], [status, error, false, []]);
  }
});

Deno.test("#6956 開關關著：後台沒設定就不多查，帳號沒開就不推，回應跟沒問一樣；沒說要問的讀取完全不變", async () => {
  const plain = await ask({ node: "PC1" });
  assertEquals([plain.reply.body, plain.asked, plain.pushed], [REPORT, false, []]);
  const off = await ask({ node: "PC1", ask: true }, { on: false });
  assertEquals([off.reply, off.rpcs, off.pushed], [plain.reply, plain.rpcs, []]);
  const closed = await ask({ node: "PC1", ask: true }, { target: null });
  assertEquals([closed.reply, closed.asked, closed.pushed], [plain.reply, true, []]);
  assertEquals((await ask({ node: "PC1", ask: "true" })).asked, false);
});
