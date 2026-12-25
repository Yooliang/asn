import { assertEquals } from "jsr:@std/assert@1";
import { findRoomPost, postMessage } from "./rooms.ts";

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

const CID = "00000000-0000-4000-8000-000000000001";
const again = async (stored: Record<string, unknown>, opts: { race?: boolean; members?: unknown } = {}) => {
  const asked: string[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    asked.push(fn);
    const data = {
      asn_relay_room_post_lookup: { seq: 5, reply: { mentions: [] }, duplicate: true, ...stored },
      asn_relay_room_post_reply: { seq: 5, reply: { mentions: [] }, duplicate: true, ...stored },
      asn_relay_room_members: "members" in opts ? opts.members : { members: [AI, AI2] },
      asn_relay_room_out_of_cards: { refs: ((args.p_members ?? []) as string[]).map((k) => REFS[k]).filter(Boolean) },
    }[fn];
    return Promise.resolve({ data, error: null });
  };
  const deps = { rpc, clientId: CID, ring: () => { throw new Error("重送不敲門鈴"); }, rosterHas: () => Promise.resolve(true) };
  const r = opts.race ? await postMessage(deps, { node: "n1" }, "r1", "嗨") : await findRoomPost(rpc, "n1", "r1", CID);
  return { ...r, asked };
};

for (const race of [false, true]) {
  const how = race ? "兩次幾乎同時到" : "第一次的回應斷掉";
  Deno.test(`#8137 ${how}、再送同一則：照那一則記下的，一樣說是哪幾位沒收到`, async () => {
    const r = await again({ from: ME, suppressed: ["w1~p02", "w1~p01"] }, { race });
    assertEquals([r.status, r.duplicate, r.body], [200, true, { ...SAME, out_of_cards: ["p01（甲）", "p02（甲）"] }]);
  });
  Deno.test(`#8137 ${how}、都收到了、AI 發話、資料庫還沒更新：重送的回應跟以前一樣，不多問`, async () => {
    for (const stored of [{ from: ME, suppressed: [] }, { from: "w2~q", suppressed: ["w1~p01"] }, {}]) {
      const r = await again(stored, { race });
      assertEquals([r.status, r.duplicate, r.body, r.asked.includes("asn_relay_room_out_of_cards")], [200, true, SAME, false]);
    }
  });
}

Deno.test("#8137 重送時已經不在群組、讀不到成員：照樣回第一次的結果", async () => {
  assertEquals((await again({ from: ME, suppressed: ["w1~p01"] }, { members: { error: "not_member" } })).body, SAME);
});
