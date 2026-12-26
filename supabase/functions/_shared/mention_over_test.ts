import { assertEquals } from "jsr:@std/assert@1";
import { postMessage } from "./rooms.ts";

const AIS = Array.from({ length: 10 }, (_, i) => ({ key: `n1~a${i}`, name: `a${i}`, label: `a${i}（甲）`, member_kind: "ai" }));

const post = async (body: string, clientId?: string) => {
  const sent: string[][] = [], kept: unknown[] = [];
  const deps = {
    ...(clientId ? { clientId } : {}),
    ring: () => Promise.resolve(),
    rosterHas: () => Promise.resolve(true),
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "asn_relay_room_members") return Promise.resolve({ data: { members: AIS }, error: null });
      sent.push(args.p_mentions as string[]);
      kept.push(args.p_reply);
      return Promise.resolve({ data: { seq: 5, bell_topics: [] }, error: null });
    },
  };
  const r = await postMessage(deps as unknown as Parameters<typeof postMessage>[0], { node: "n1" }, "r1", body);
  return { body: r.body as Record<string, unknown>, sent: sent[0], kept: kept[0] };
};
const call = (n: number) => AIS.slice(0, n).map((a) => `@${a.name}`).join(" ");

Deno.test("#7627 一則點 10 位：前 8 位照舊叫到，後 2 位的名字回給發話的人", async () => {
  const r = await post(call(10));
  assertEquals(r.sent, AIS.slice(0, 8).map((a) => a.key));
  assertEquals(r.body, { seq: 5, mentions: r.sent, over_limit: ["a8（甲）", "a9（甲）"] });
});

Deno.test("#7627 剛好 8 位、同一位點很多次、不在群組的人：不多這一欄", async () => {
  assertEquals("over_limit" in (await post(call(8))).body, false);
  assertEquals("over_limit" in (await post(`${call(8)} ${call(8)}`)).body, false);
  assertEquals((await post(`${call(8)} @路人`)).body, { seq: 5, mentions: AIS.slice(0, 8).map((a) => a.key), unmatched: ["路人"] });
});

Deno.test("#7627 沒等到回應會照原樣再送一次：存下來的那份回應也有沒點到的人", async () => {
  const r = await post(call(10), "11111111-1111-4111-8111-111111111111");
  assertEquals(r.kept, { mentions: r.sent, over_limit: ["a8（甲）", "a9（甲）"] });
});
