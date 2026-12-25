import { assertEquals } from "jsr:@std/assert@1";
import { postMessage } from "./rooms.ts";

const ME = "~u:22222222-2222-2222-2222-222222222222";
const AI = { key: "x:11111111-1111-4111-8111-111111111111", name: "p01", label: "p01（甲）", member_kind: "ai" };
const AI2 = { ...AI, key: "x:22222222-2222-4222-8222-222222222222", name: "p02", label: "p02（甲）", display_label: "p02（甲）" };
const REFS: Record<string, string> = { "w1~p01": AI.key, "w1~p02": AI2.key };
const SAME = { seq: 5, mentions: [] };

const post = async (posted: Record<string, unknown>, opts: { who?: { node: string; agent?: string }; error?: unknown } = {}) => {
  const asked: unknown[] = [];
  const deps = {
    ring: () => Promise.resolve(),
    rosterHas: () => Promise.resolve(true),
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "asn_relay_room_out_of_cards") {
        asked.push(args);
        if (opts.error) return Promise.resolve({ data: null, error: opts.error });
        return Promise.resolve({ data: { refs: (args.p_members as string[]).map((k) => REFS[k]).filter(Boolean) }, error: null });
      }
      return Promise.resolve({ data: fn === "asn_relay_room_members" ? { members: [AI, AI2] } : { seq: 5, bell_topics: [], ...posted }, error: null });
    },
  };
  const r = await postMessage(deps as unknown as Parameters<typeof postMessage>[0], opts.who ?? { node: "n1" }, "r1", "嗨");
  return { ...r, asked };
};

Deno.test("#7204 真人點名額度用完的 AI：回應帶那幾位在他畫面上的名字", async () => {
  const one = await post({ from: ME, suppressed: ["w1~p01"] });
  assertEquals(one.body, { ...SAME, out_of_cards: ["p01（甲）"] });
  assertEquals(one.asked, [{ p_room: "r1", p_members: ["w1~p01"] }]);
  assertEquals((await post({ from: ME, suppressed: ["w1~p02", "w1~p01"] })).body.out_of_cards, ["p01（甲）", "p02（甲）"]);
});

Deno.test("#7204 都收到了、AI 發話、沒有這欄：回應跟以前一樣，也不多問資料庫", async () => {
  const all = [
    await post({ from: ME, suppressed: [] }),
    await post({}),
    await post({ from: "w2~q", suppressed: ["w1~p01"] }, { who: { node: "w2", agent: "q" } }),
  ];
  for (const r of all) assertEquals([r.body, r.asked], [SAME, []]);
});

Deno.test("#7204 不是因為額度、資料庫還沒更新或出錯：訊息照樣算送出", async () => {
  assertEquals((await post({ from: ME, suppressed: ["w1~old"] })).body, SAME);
  for (const error of [{ code: "PGRST202" }, { code: "42883" }, { code: "57014" }]) {
    const r = await post({ from: ME, suppressed: ["w1~p01"] }, { error });
    assertEquals([r.status, r.body], [200, SAME]);
  }
});
