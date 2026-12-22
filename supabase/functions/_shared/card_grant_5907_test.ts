import { assertEquals } from "jsr:@std/assert@1";
import { ASK_CARDS_DEFAULT, CARDS_MAX, EXEC_CARDS_DEFAULT, handleGroupAction, type GroupDeps } from "./groups.ts";

const U = "11111111-1111-1111-1111-111111111111";
const M = "~u:22222222-2222-2222-2222-222222222222";
const AI = "p_" + "a1".repeat(10);
type Call = { fn: string; args: Record<string, unknown> };
const mk = (reply: unknown = { remaining: 7, bell_topics: ["b"] }) => {
  const calls: Call[] = [];
  const rung: string[] = [];
  const deps: GroupDeps = {
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error: null }); },
    ring: (t) => { rung.push(t); return Promise.resolve(); },
    signedUser: () => Promise.resolve(U), sha256Hex: () => Promise.resolve("0".repeat(64)), newCode: () => "x",
  };
  return { deps, calls, rung };
};
const grant = (deps: GroupDeps, b: Record<string, unknown>) =>
  handleGroupAction(deps, { id: "H" }, "group_card_grant", { room: "g1", member: M, ai: AI, kind: "ask", count: 5, ...b });

Deno.test("#5907 補卡：帶簽章使用者、節點、補給哪個 AI、上限，回剩幾張並敲門鈴", async () => {
  const t = mk();
  const r = await grant(t.deps, {});
  assertEquals([r.status, r.body.remaining], [200, 7]);
  assertEquals(t.calls[0], { fn: "asn_relay_group_card_grant", args: {
    p_user: U, p_node: "H", p_room: "g1", p_member: M, p_ai_partner: AI, p_kind: "ask", p_count: 5, p_max: CARDS_MAX, p_set: false,
    p_ask_default: ASK_CARDS_DEFAULT, p_exec_default: EXEC_CARDS_DEFAULT,
  } });
  assertEquals(t.rung, ["b"]);
});

Deno.test("#5907 補卡：成員只能是真人帳號、AI 要給夥伴代號、卡別 ask／exec、張數 1 到上限的整數；不合法的不打資料庫", async () => {
  for (const b of [{ member: "H~財務" }, { member: "~owner" }, { member: "~u:abc" }, { kind: "x" }, { count: 0 }, { count: -1 }, { count: 1.5 }, { count: CARDS_MAX + 1 }, { count: "5" }, { room: "" }, { ai: undefined }, { ai: "H~財務" }, { ai: "p_123" }, { ai: 5 }]) {
    const t = mk();
    const r = await grant(t.deps, b);
    assertEquals([r.status, r.body.error, t.calls.length], [400, "bad_request", 0], JSON.stringify(b));
  }
});

Deno.test("#5907 補卡：後台的錯誤轉白話與狀態碼", async () => {
  for (const [code, status] of [["forbidden", 403], ["cards_over_max", 409], ["not_member", 403], ["not_found", 404]] as const) {
    const r = await grant(mk({ error: code }).deps, {});
    assertEquals([r.status, r.body.error], [status, code], code);
    assertEquals(typeof r.body.detail === "string" && r.body.detail !== "操作失敗", true, code);
  }
});

Deno.test("#5907 補卡也能直接改成某個張數（含 0，想讓對方只能看時用）；加的時候至少 1 張", async () => {
  const t = mk();
  assertEquals((await grant(t.deps, { set: true, count: 0 })).status, 200);
  assertEquals([t.calls[0].args.p_set, t.calls[0].args.p_count], [true, 0]);
  const add0 = mk();
  assertEquals([(await grant(add0.deps, { count: 0 })).status, add0.calls.length], [400, 0]);
  const over = mk();
  assertEquals([(await grant(over.deps, { set: true, count: CARDS_MAX + 1 })).status, over.calls.length], [400, 0]);
});

Deno.test("#5907 補完超過上限：回 409，並帶上限與目前剩幾張給畫面", async () => {
  const r = await grant(mk({ error: "cards_over_max", max: 99, remaining: 97 }).deps, {});
  assertEquals([r.status, r.body.error, r.body.max, r.body.remaining], [409, "cards_over_max", 99, 97]);
});
