import { assertEquals } from "jsr:@std/assert@1";
import { cleanDisplayName } from "./account.ts";
import { parseMentions, unmatchedMentions } from "./rooms.ts";
import { visibleName } from "./visible_name.ts";

const RL = "\u202e", Z = "\u200b";

Deno.test("看不見的字：拿掉後是空的就當沒填；表情與從右往左的文字照原樣（#8044）", () => {
  for (const n of [Z, "\u3164", "\u2800", "\u200d", "\u00ad", RL, " \ufeff "]) {
    assertEquals(visibleName(n), "");
    assertEquals(cleanDisplayName(n), null);
  }
  for (const n of ["👨‍👩‍👧", "👍🏽", "❤️", "مرحبا", "שלום", "王"]) assertEquals(cleanDisplayName(n), n);
  assertEquals(cleanDisplayName(`王小明${RL}abc`), "王小明abc");
});

Deno.test("以前存進去、帶看不見的字的名字：照畫面上看到的名字點得到（#8044）", () => {
  const who = (key: string, name: string) => ({ key, name, kind: "member" }) as unknown as Parameters<typeof parseMentions>[1][number];
  const a = who("~u:a", `小華${RL}`), b = who("~u:b", "小明"), c = who("~u:c", `小明${Z}`);
  assertEquals(parseMentions("@小華 看一下", [a, b]), ["~u:a"]);
  assertEquals(parseMentions(`@小華${RL} 看一下`, [a, b]), ["~u:a"]);
  assertEquals(unmatchedMentions("@小華 看一下", [a, b]), []);
  assertEquals(parseMentions("@小明 看一下", [b, c]), []);
});
