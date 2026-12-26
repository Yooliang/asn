import { assertEquals } from "jsr:@std/assert@1";
import { isSilentAiMsg, parseMentions, postMessage, type RoomDeps, type RoomMember, unmatchedMentions, withoutQuote } from "./rooms.ts";

const MEMBERS: RoomMember[] = [
  { key: "~u:1", name: "王小姐", kind: "human", member_kind: "human" },
  { key: "H~阿寶", name: "阿寶", label: "阿寶（牧陽）", display_label: "阿寶（工作機）", kind: "window", member_kind: "ai" },
];
const post = async (body: string, replyTo: number | null = null) => {
  const sent: Record<string, unknown>[] = [];
  const deps = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "asn_relay_room_members") return { data: { members: MEMBERS }, error: null };
      sent.push(args);
      return { data: { seq: 9, bell_topics: [] }, error: null };
    },
    ring: async () => {},
  } as unknown as RoomDeps;
  const r = await postMessage(deps, { node: "H", owner: true }, "r1", body, replyTo);
  return { mentions: sent[0].p_mentions, body: sent[0].p_body, reply: r.body as Record<string, unknown> };
};

Deno.test("#7575 群組回覆：引用那一行裡的 @名字不算點名，只看自己打的字；內文照原樣存", async () => {
  const text = "↩ 回覆 王小姐：@阿寶（工作機） 幫我查報價\n@王小姐 我來處理就好";
  const out = await post(text, 3);
  assertEquals(out.mentions, ["~u:1"]);
  assertEquals(out.body, text);
  assertEquals((await post("↩ 回覆 王小姐：@阿寶（工作機） 幫我查報價\n@阿寶（工作機） 還要運費", 3)).mentions, ["H~阿寶"], "自己又點一次就算");
  assertEquals((await post("↩ 回覆 王小姐：@不在的人 在嗎\n他離職了", 3)).reply.unmatched, undefined, "引用裡的人不在群組，也不提醒");
});

Deno.test("#7575 只拿掉開頭那一行引用；沒有引用、引用寫在中間都照舊", () => {
  assertEquals(withoutQuote("↩ 回覆 王小姐：好\n第二行\n↩ 回覆 王小姐：好"), "第二行\n↩ 回覆 王小姐：好");
  assertEquals(withoutQuote("@阿寶 看一下"), "@阿寶 看一下");
  assertEquals(withoutQuote("我想回覆 王小姐：@阿寶"), "我想回覆 王小姐：@阿寶");
});

Deno.test("#8141 回覆時傳檔案：引用在檔名那一行下面，引用裡的 @名字一樣不算點名；自己點的照算", async () => {
  const text = "〔檔案〕說明.txt\n↩ 回覆 王小姐：@阿寶（工作機） 幫我找@不在的人\n@王小姐 用這種";
  const out = await post(text, 3);
  assertEquals([out.mentions, out.reply.unmatched, out.body], [["~u:1"], undefined, text]);
  assertEquals((await post("〔照片〕a.webp\n〔檔案〕b.txt\n↩ 回覆 王小姐：@阿寶（工作機） 幫我查", 3)).mentions, []);
  assertEquals((await post("〔檔案〕說明.txt\n@阿寶 看這份", 3)).mentions, ["H~阿寶"], "沒有引用的說明照舊");
  assertEquals(withoutQuote("〔檔案〕說明.txt\n↩ 回覆 王小姐：好\n用這種"), "〔檔案〕說明.txt\n用這種");
  assertEquals(withoutQuote("〔檔案〕說明.txt\n先看\n↩ 回覆 王小姐：@阿寶"), "〔檔案〕說明.txt\n先看\n↩ 回覆 王小姐：@阿寶");
});

Deno.test("#7575 AI 回覆時引用裡有不在群組的名字：照沒點名處理", () => {
  const ai = { from: "H~阿寶", from_kind: "ai", mentions: [] as string[] };
  assertEquals(isSilentAiMsg({ ...ai, body: "↩ 回覆 王小姐：@不在的人 在嗎\n我來回答" }, MEMBERS), true);
});

Deno.test("#7575 名字後面直接接表情，點得到；接字就不算", () => {
  assertEquals(parseMentions("@阿寶😀", MEMBERS), ["H~阿寶"]);
  assertEquals(parseMentions("@阿寶👍🏽 看一下", MEMBERS), ["H~阿寶"]);
  assertEquals(parseMentions("@阿寶𠮷", MEMBERS), [], "後面接的是字（兩個碼元的罕用字）");
  assertEquals(parseMentions("@阿寶你好", MEMBERS), []);
  assertEquals(unmatchedMentions("@阿寶😀", MEMBERS), []);
});

Deno.test("#7575 全形的＠一樣點得到；中文字、表情後面的 @ 對不到人也會提醒", () => {
  assertEquals(parseMentions("麻煩＠阿寶 看", MEMBERS), ["H~阿寶"]);
  assertEquals(unmatchedMentions("麻煩@阿保 看", MEMBERS), ["阿保"]);
  assertEquals(unmatchedMentions("😀＠阿保 看", MEMBERS), ["阿保"]);
  assertEquals(unmatchedMentions("寄到 wang.a@b.com 或 https://x.tw/@abc", MEMBERS), []);
});

Deno.test("#7575 信箱和網址裡的 @名字不算點名；旁邊真的點到的照算", () => {
  const m: RoomMember[] = [{ key: "H~Claude", name: "Claude", kind: "window", member_kind: "ai" }, ...MEMBERS];
  assertEquals(parseMentions("寄到 support@claude.ai 就好", m), []);
  assertEquals(parseMentions("看 https://medium.com/@claude/post 和 www.tiktok.com/@claude", m), []);
  assertEquals(parseMentions("https://a.com/x，@Claude 看一下", m), ["H~Claude"]);
  assertEquals(parseMentions("support@claude.ai 那封 @claude 回一下", m), ["H~Claude"]);
  assertEquals(parseMentions("OK@阿寶 麻煩了", m), ["H~阿寶"], "英文字後面直接點名照舊");
  assertEquals(parseMentions("找 @Claude.謝謝", m), ["H~Claude"]);
});

Deno.test("#7575 網址已經收尾，緊接著的點名照算", () => {
  const m: RoomMember[] = [{ key: "H~Claude", name: "Claude", kind: "window", member_kind: "ai" }, ...MEMBERS];
  assertEquals(parseMentions("[這](https://x.tw/a)@阿寶 看", m), ["H~阿寶"]);
  assertEquals(parseMentions("<https://x.tw/a>@阿寶", m), ["H~阿寶"]);
  assertEquals(parseMentions("(www.a.com)@Claude 看", m), ["H~Claude"]);
  assertEquals(parseMentions('"https://x.tw/a"@阿寶 看', m), ["H~阿寶"]);
  assertEquals(unmatchedMentions("[這](https://x.tw/a)@阿保 看", m), ["阿保"], "對不到人也會提醒");
});
