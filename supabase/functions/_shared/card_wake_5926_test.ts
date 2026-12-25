import { assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT } from "./card_quota.ts";
import { postMessage, type RoomDeps, type RoomMember } from "./rooms.ts";

const MEMBERS: RoomMember[] = [
  { key: "W~網站夥伴", name: "網站夥伴", role: "member", kind: "window", node_role: "member", member_kind: "ai" },
];

Deno.test("#5926 發言（一般與回覆版）都把系統預設張數傳給後台，後台才算得出還沒建立額度的人有幾張", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push([fn, args]);
      if (fn === "asn_relay_room_members") return Promise.resolve({ data: { members: MEMBERS }, error: null });
      return Promise.resolve({ data: { seq: 7, bell_topics: [] }, error: null });
    },
    ring: () => Promise.resolve(),
  } as unknown as RoomDeps;
  assertEquals((await postMessage(deps, { node: "H" }, "r1", "@網站夥伴 問一下")).status, 200);
  assertEquals((await postMessage(deps, { node: "H" }, "r1", "@網站夥伴 再問", 7)).status, 200);
  const posts = calls.filter(([fn]) => fn !== "asn_relay_room_members");
  assertEquals(posts.map(([fn]) => fn), ["asn_relay_room_post", "asn_relay_room_post_reply"]);
  for (const [, args] of posts) {
    assertEquals(args.p_ask_default, ASK_CARDS_DEFAULT);
    assertEquals(args.p_exec_default, EXEC_CARDS_DEFAULT);
    assertEquals(args.p_mentions, ["W~網站夥伴"]);
  }
});
