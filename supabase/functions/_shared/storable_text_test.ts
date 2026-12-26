import { assertEquals, assertMatch } from "jsr:@std/assert@1";
import { storableText } from "./storable_text.ts";
import { handleNodeRoomAction } from "./rooms.ts";

const read = (p: string) => Deno.readTextFile(new URL(p, import.meta.url));

Deno.test("#7192 存得進資料庫的內文：拿掉空字元、切壞的半個表情換成替代字，其他一字不動", () => {
  assertEquals(storableText("甲\u0000乙\u0000"), "甲乙");
  assertEquals(storableText("早安😀".slice(0, 3)), "早安\ufffd");
  const kept = "第一行\n\t縮排 😀 👩‍👩‍👧 \u0001 é\u200b";
  assertEquals(storableText(kept), kept);
  assertEquals(storableText(storableText("a\u0000\ud83d")), "a\ufffd");
});

const roomPost = async (body: string) => {
  const posted: unknown[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn.startsWith("asn_relay_room_post")) { posted.push(args.p_body); return Promise.resolve({ data: { seq: 1, bell_topics: [] }, error: null }); }
      return Promise.resolve({ data: { members: [], agents: [] }, error: null });
    },
    ring: () => Promise.resolve(true),
    rosterHas: () => Promise.resolve(true),
  } as unknown as Parameters<typeof handleNodeRoomAction>[0];
  const r = await handleNodeRoomAction(deps, { id: "n1" } as Parameters<typeof handleNodeRoomAction>[1], "room_post", { room: "r1", body });
  return { status: r.status, posted };
};

Deno.test("#7192 群組發話：夾空字元照樣送出；整則只有空字元當成空內文", async () => {
  assertEquals(await roomPost("貼上\u0000的字"), { status: 200, posted: ["貼上的字"] });
  assertEquals(await roomPost("\u0000"), { status: 400, posted: [] });
});

Deno.test("#7192 一般寄信也走同一支", async () => {
  const src = await read("../relay/index.ts");
  assertMatch(src, /p_body: storableText\(b\.body\)/);
});
