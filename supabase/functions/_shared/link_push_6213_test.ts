import { assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";

const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const WHO = { tenant: TENANT, node: "PC1" };
const PATH = "/link/internal";
const MAIL = "33333333-3333-4333-8333-333333333333";
const TAKE = "asn_relay_link_take";

type Pushed = { v: number; op: string; nodes: string[]; frame: Record<string, unknown> };

function world(hang: boolean) {
  const order: string[] = [];
  const takes: Record<string, unknown>[] = [];
  const pushed: Pushed[] = [];
  let arrive = () => {};
  let release = () => {};
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const data: Record<string, unknown> = {
    asn_relay_send: { id: MAIL, bell_topic: "bell-W1" },
    asn_relay_room_members: { members: [] },
    asn_relay_room_post: { seq: 9, bell_topics: ["bell-W1", "bell-W2"] },
    asn_relay_roster_has: true,
    [TAKE]: [{ node: "W1", tenant: TENANT, user: null, items: [{ seq: 41, mail: { id: MAIL, body: "嗨" } }] }],
    asn_relay_attach_for: [],
  };
  const fake: EntryFake = {
    rpc: async (fn, args) => {
      order.push(fn);
      if (fn === TAKE) takes.push(args);
      else if (fn === "asn_relay_touch_active" && takes.length > 0) await arrived;
      return { data: data[fn] ?? null, error: null };
    },
    ring: (topic) => { order.push(topic); return Promise.resolve(); },
    other: async (path, req) => {
      if (path !== PATH) return null;
      pushed.push(await req.json());
      arrive();
      if (hang) await held;
      return Response.json({ ok: true, delivered: 1 });
    },
  };
  return { fake, order, takes, pushed, release };
}

async function withLink<T>(on: boolean, fn: () => Promise<T>): Promise<T> {
  const vars = { [LINK_INTERNAL_SECRET_ENV]: "s".repeat(40), [LINK_INTERNAL_URL_ENV]: "http://relay.test" + PATH };
  for (const [k, v] of Object.entries(vars)) on ? Deno.env.set(k, v) : Deno.env.delete(k);
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(vars)) Deno.env.delete(k);
  }
}

const CALLS = {
  send: [{ to_node: "W1", from_agent: "小甲", body: "嗨" }, { p_topics: ["bell-W1"], p_mail: MAIL }],
  room_post: [{ room: "groom0000001", as_agent: "小甲", body: "嗨" }, { p_topics: ["bell-W1", "bell-W2"], p_room: "groom0000001", p_room_seq: 9 }],
} as const;

Deno.test({
  name: "#6213 整支進入點：後台開關沒開，寄信與群組發言不多打任何資料庫與對外呼叫；開了就在敲完門鈴後推，Worker 卡住也不擋回應",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    for (const [action, [body, take]] of Object.entries(CALLS)) {
      const off = world(false);
      const plain = await withLink(false, () => relayCall(off.fake, WHO, action, body));
      assertEquals(plain.status, 200, action);
      assertEquals([off.takes, off.pushed], [[], []], action);
      assertEquals(off.order.includes("bell-W1"), true, action);

      const on = world(true);
      const reply = await withLink(true, () => relayCall(on.fake, WHO, action, body));
      assertEquals(reply, plain, action);
      assertEquals(on.takes, [take], action);
      assertEquals(on.pushed, [{ v: 1, op: "push", nodes: ["W1"], frame: { v: 1, t: "msg", seq: 41, kind: "mail", fmt: 1, a: "inbox", b: { messages: [{ id: MAIL, body: "嗨" }] } } }], action);
      assertEquals(on.order.indexOf("bell-W1") < on.order.indexOf(TAKE), true, action);
      assertEquals(on.order.filter((x) => ![TAKE, "asn_relay_attach_for", "asn_relay_mail_tips"].includes(x)), off.order, action);
      on.release();
    }
  },
});
