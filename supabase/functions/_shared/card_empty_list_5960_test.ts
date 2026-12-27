import { assert, assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT } from "./card_quota.ts";
import { CARD_FIND_MAX, type GroupDeps, handleGroupAction } from "./groups.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS } from "./web_session.ts";

const U = "11111111-1111-1111-1111-111111111111";
function mk(data: unknown, signed: string | null = U) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve({ data, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(signed),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
  } as unknown as GroupDeps;
  return { deps, calls };
}
const act = (deps: GroupDeps, action: string, body: unknown) => handleGroupAction(deps, { id: "P1" }, action, body);

Deno.test("#5960 用完清單：本人簽章打後台，原樣回清單；另帶本人的預設可用額度給協作頁（#5961）", async () => {
  const rows = [{ member: "x:0b9c4a52-6d3e-4f8a-9b1c-2e7d5f6a8c90", name: "小美", ai_name: "網站夥伴", partner_id: "p1", ask: 0, exec: 1, empty: ["ask"], empty_at: "2026-12-22T05:00:00Z", room: "g1" }];
  const t = mk({ rows });
  const r = await act(t.deps, "group_card_empty_list", {});
  assertEquals([r.status, r.body], [200, { rows, defaults: { ask: ASK_CARDS_DEFAULT, exec: EXEC_CARDS_DEFAULT } }]);
  assertEquals(t.calls.map((c) => c.fn).sort(), ["asn_relay_card_default_get", "asn_relay_group_card_empty_list"]);
  assertEquals(t.calls.find((c) => c.fn === "asn_relay_group_card_empty_list")?.args, { p_user: U, p_node: "P1" });
});

Deno.test("#5960 找人：去掉前後空白再打後台；還沒建立的（後台回空）補上預設，有值的不動", async () => {
  const t = mk({ people: [
    { name: "小美", cards: [{ ai_name: "另一位", partner_id: "p2", ask: null, exec: null, room: "g1", member: "x:0b9c4a52-6d3e-4f8a-9b1c-2e7d5f6a8c90" }, { ai_name: "網站夥伴", partner_id: "p1", ask: 0, exec: 1, room: "g1", member: "x:0b9c4a52-6d3e-4f8a-9b1c-2e7d5f6a8c90" }] },
    { name: "小美的朋友", cards: [] },
  ] });
  const r = await act(t.deps, "group_card_find", { q: "  小美 " });
  assertEquals(r.status, 200);
  assertEquals(t.calls, [{ fn: "asn_relay_group_card_find", args: { p_user: U, p_node: "P1", p_q: "小美" } }]);
  const p = r.body.people as { cards: { ask: unknown; exec: unknown }[] }[];
  assertEquals(p[0].cards.map((c) => [c.ask, c.exec]), [[ASK_CARDS_DEFAULT, EXEC_CARDS_DEFAULT], [0, 1]]);
  assertEquals(p[1].cards, []);
});

Deno.test("#5960 找人：空白、太長、控制字元、不是字串都在打資料庫前回 bad_request", async () => {
  for (const body of [{ q: "" }, { q: "   " }, { q: "a".repeat(CARD_FIND_MAX + 1) }, { q: "小\u0000美" }, { q: 3 }, {}, null]) {
    const t = mk({ people: [] });
    const r = await act(t.deps, "group_card_find", body);
    assertEquals([r.status, r.body.error], [400, "bad_request"], JSON.stringify(body));
    assertEquals(t.calls.length, 0, JSON.stringify(body));
  }
  assertEquals((await act(mk({ people: [] }).deps, "group_card_find", { q: "字".repeat(CARD_FIND_MAX) })).status, 200, "剛好上限可以");
});

Deno.test("#5960 沒本人簽章 401、不碰資料庫；網頁登入後可讀（A 級）", async () => {
  for (const action of ["group_card_empty_list", "group_card_find"]) {
    const t = mk({}, null);
    assertEquals((await act(t.deps, action, { q: "小美" })).status, 401, action);
    assertEquals(t.calls.length, 0, action);
    assert(WEB_ALLOWED_ACTIONS.has(action), action);
    assert(WEB_ACTION_LEVELS.A.includes(action), action);
  }
});

Deno.test("#5961 用完清單帶的預設：本人設過就回本人的，讀不到回 10／3", async () => {
  const calls: string[] = [];
  const deps = {
    rpc: (fn: string) => {
      calls.push(fn);
      return Promise.resolve({ data: fn === "asn_relay_card_default_get" ? { ask: 4, exec: 0 } : { rows: [] }, error: null });
    },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(U),
    sha256Hex: () => Promise.resolve("0".repeat(64)),
    newCode: () => "abcdefghijklmnopqrstuvwx",
  } as unknown as GroupDeps;
  assertEquals((await act(deps, "group_card_empty_list", {})).body, { rows: [], defaults: { ask: 4, exec: 0 } });
});
