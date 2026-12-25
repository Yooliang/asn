import { assertEquals } from "jsr:@std/assert@1";
import { cleanDisplayName } from "./account.ts";
import { type GroupDeps, handleGroupAction } from "./groups.ts";
import { parseMentions, unmatchedMentions } from "./rooms.ts";
import { visibleName } from "./visible_name.ts";

const RL = "\u202e", Z = "\u200b";
const PROBES: { blank: string[]; same: string[] } = JSON.parse(Deno.readTextFileSync(new URL("../../../app/test/fixtures/visible-names.json", import.meta.url)));

Deno.test("看不見的字：拿掉後是空的就當沒填；表情與從右往左的文字照原樣（#8044）", () => {
  for (const n of PROBES.blank) {
    assertEquals(visibleName(n), "");
    assertEquals(cleanDisplayName(n), null);
  }
  for (const n of PROBES.same) assertEquals(cleanDisplayName(n), n);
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

Deno.test("群組建立、升級、改名：看不見的字先拿掉；建立和改名拿掉後是空的就退（#8044）", async () => {
  const sent: string[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "asn_relay_card_default_get") return Promise.resolve({ data: { ask: null, exec: null }, error: null });
      if (/_(create|rename|upgrade)$/.test(fn)) sent.push(JSON.stringify(args));
      return Promise.resolve({ data: { ok: true }, error: null });
    },
    ring: () => Promise.resolve(), signedUser: () => Promise.resolve("11111111-1111-1111-1111-111111111111"),
    sha256Hex: () => Promise.resolve("0".repeat(64)), newCode: () => "abcdefghijklmnopqrstuvwx",
  } as unknown as GroupDeps;
  const me = { id: "H" } as unknown as Parameters<typeof handleGroupAction>[1];
  const go = (name: string) => [
    ["group_create", { name }], ["group_rename", { room: "g1", name }], ["group_upgrade", { agent: "財務", extra: ["H~a"], name }],
  ].map(([action, body]) => handleGroupAction(deps, me, action as string, body));
  assertEquals((await Promise.all(go(`財務${RL}小組`))).map((r) => r.status), [200, 200, 200]);
  assertEquals(sent.splice(0).map((a) => a.includes('"財務小組"')), [true, true, true]);
  assertEquals((await Promise.all(go(Z))).map((r) => r.status), [400, 400, 200]);
  assertEquals(sent.map((a) => a.includes(Z)), [false]);
});
