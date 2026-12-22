import { assertEquals } from "jsr:@std/assert@1";
import { CARDS_MAX, handleGroupAction, type GroupDeps } from "./groups.ts";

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
  assertEquals(t.calls[0], { fn: "asn_relay_group_card_grant", args: { p_user: U, p_node: "H", p_room: "g1", p_member: M, p_ai_partner: AI, p_kind: "ask", p_count: 5, p_max: CARDS_MAX } });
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
  for (const [code, status] of [["forbidden", 403], ["no_cards", 409], ["cards_over_max", 409], ["not_member", 403], ["not_found", 404]] as const) {
    const r = await grant(mk({ error: code }).deps, {});
    assertEquals([r.status, r.body.error], [status, code], code);
    assertEquals(typeof r.body.detail === "string" && r.body.detail !== "操作失敗", true, code);
  }
});
