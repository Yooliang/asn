import { assertEquals } from "jsr:@std/assert@1";
import { type LinkRef, pushDownlink, pushMailBell } from "./link_push.ts";

async function taken(pin: string | undefined, ref?: LinkRef): Promise<Record<string, unknown>[]> {
  const seen: Record<string, unknown>[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    if (fn === "asn_relay_link_take") seen.push(args);
    return Promise.resolve({ data: [], error: null });
  };
  const link = { env: (k: string) => (k === "ASN_WEB_PIN" ? pin : undefined), fetch: () => Promise.resolve(new Response()), now: Date.now };
  await pushDownlink({ room: { rpc } as unknown as Parameters<typeof pushDownlink>[0]["room"], link }, "bell-W1", ref);
  return seen;
}

const REFS: [LinkRef | undefined, Record<string, unknown>][] = [
  [undefined, { p_topics: ["bell-W1"] }],
  [{ mail: "m1" }, { p_topics: ["bell-W1"], p_mail: "m1" }],
  [{ room: "g1", seq: 9, topics: ["bell-W1", "bell-W2"] }, { p_topics: ["bell-W1", "bell-W2"], p_room: "g1", p_room_seq: 9 }],
];

Deno.test("往下送：網頁的 PIN 打開才多帶 p_pin，沒打開時跟現在一樣", async () => {
  for (const [ref, args] of REFS) {
    assertEquals(await taken("1", ref), [{ ...args, p_pin: true }]);
    for (const off of [undefined, "", "0"]) assertEquals(await taken(off, ref), [args]);
  }
});

Deno.test("t9428 叫網頁來收信時也問過密碼：鎖著的網頁由資料庫擋下，沒開密碼功能時不多帶", async () => {
  const asked = async (pin?: string) => {
    const seen: unknown[] = [];
    const rpc = (fn: string, args: Record<string, unknown>) => {
      if (fn === "asn_relay_link_news_nodes") seen.push(args);
      return Promise.resolve({ data: fn === "asn_relay_link_cmd_target" ? null : [], error: null });
    };
    const link = { env: (k: string) => (k === "ASN_WEB_PIN" ? pin : undefined), fetch: () => Promise.resolve(new Response()), now: Date.now };
    await pushMailBell({ rpc: rpc as unknown as Parameters<typeof pushMailBell>[0]["rpc"], link }, "bell-W1");
    return seen;
  };
  assertEquals(await asked("1"), [{ p_topics: ["bell-W1"], p_pin: true }]);
  assertEquals(await asked(), [{ p_topics: ["bell-W1"] }]);
});
