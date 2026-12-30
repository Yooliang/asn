import { assert, assertEquals } from "jsr:@std/assert@1";
import type { LaunchDeps } from "./launch.ts";
import { handleNodePartnerOpAction, listPartnerOps, parsePartnerOp, partnerOpErrorText, type PartnerOpRequest, requestPartnerOp, sanitizeResult } from "./partner_ops.ts";

type Call = { fn: string; args: Record<string, unknown> };
function fakeDeps(answer: (c: Call) => unknown = () => ({ id: "11111111-1111-1111-1111-111111111111", bell_topic: "bell-H" })) {
  const calls: Call[] = [];
  const rings: string[] = [];
  const deps: LaunchDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: answer({ fn, args }), error: null });
    },
    ring: (t) => {
      rings.push(t);
      return Promise.resolve();
    },
  };
  return { deps, calls, rings };
}
const USER = "99999999-9999-9999-9999-999999999999";
const OK = { node: "H", name: "小文", op: "close" as const };
const ID = "22222222-2222-2222-2222-222222222222";

Deno.test("沒有本人簽章：下令與查進度都是 401，完全不打資料庫", async () => {
  const { deps, calls, rings } = fakeDeps();
  const a = await requestPartnerOp(deps, "P", OK, null);
  assertEquals([a.status, a.body.error], [401, "unauthorized"]);
  const b = await listPartnerOps(deps, "P", [ID], null);
  assertEquals(b.status, 401);
  const c = await handleNodePartnerOpAction(deps, { id: "P" }, "partner_op", OK, null);
  assertEquals(c.status, 401);
  assertEquals(calls, []);
  assertEquals(rings, []);
});

Deno.test("parsePartnerOp：只留該動作用得到的欄位；格式不對在進資料庫前擋下", () => {
  assertEquals(parsePartnerOp({ ...OK, new_name: "x", model: "y", note: "z" }), { ...OK, new_name: null, model: null, note: null });
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "rename", new_name: "小文二號", model: "m" }), { node: "H", name: "小文", op: "rename", new_name: "小文二號", model: null, note: null });
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "rename", new_name: "-rf" }), { error: "bad_name" });
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "rename" }), { error: "bad_name" });
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "model", model: "opus[1m]" }), { node: "H", name: "小文", op: "model", new_name: null, model: "opus[1m]", note: null });
  for (const bad of ["", "a b", "a;b", "a'b", "$(x)", "a//b", "x".repeat(101), "--help ", "a\nb"]) {
    assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "model", model: bad }), { error: "bad_model" }, bad);
  }
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "model" }), { error: "bad_model" });
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "handover", note: "  接著做  " }), { node: "H", name: "小文", op: "handover", new_name: null, model: null, note: "接著做" });
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "handover", note: "x".repeat(1001) }), { error: "bad_note" });
  assertEquals((parsePartnerOp({ node: "H", name: "小文", op: "handover", note: "x".repeat(1000) }) as { note: string }).note.length, 1000);
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "handover", note: 5 }), { error: "bad_note" });
  assertEquals(parsePartnerOp({ node: "H", name: "Gemini", op: "restart", model: "x", note: "y", new_name: "z" }), { node: "H", name: "Gemini", op: "restart", new_name: null, model: null, note: null }, "重開：只收 node／name／op");
  assertEquals(parsePartnerOp({ node: "H", name: "Grok", op: "remove", model: "x", note: "y", new_name: "z" }), { node: "H", name: "Grok", op: "remove", new_name: null, model: null, note: null }, "移除（0.2 B3）：只收 node／name／op");
  assertEquals(parsePartnerOp({ node: "H", name: "小文", op: "resume", session_id: "../x", note: "z", new_name: "y" }), { node: "H", name: "小文", op: "resume", new_name: null, model: null, note: null }, "喚醒：只收 node／name／op，session 由後台從夥伴記錄查，不收用戶端的");
  assertEquals(parsePartnerOp({ node: "H", name: "Gemini", op: "interrupt", model: "x", note: "y", new_name: "z" }), { node: "H", name: "Gemini", op: "interrupt", new_name: null, model: null, note: null }, "停下這一輪（#7962）：只收 node／name／op");
  assertEquals(parsePartnerOp({ node: "H", name: "Gemini", op: "new_chat", model: "x", note: "y", new_name: "z" }), { node: "H", name: "Gemini", op: "new_chat", new_name: null, model: null, note: null }, "開新對話（#1917）：只收 node／name／op");
  assertEquals(parsePartnerOp({ ...OK, op: "kill" }), { error: "bad_request" });
  assertEquals(parsePartnerOp({ ...OK, node: "H;drop" }), { error: "bad_request" });
  assertEquals(parsePartnerOp({ ...OK, name: "" }), { error: "bad_request" });
  assertEquals(parsePartnerOp({ ...OK, name: "a\nb" }), { error: "bad_request" });
  assertEquals(parsePartnerOp([OK]), { error: "bad_request" });
});

Deno.test("requestPartnerOp：通過就呼叫資料庫函式（帶簽章者）並敲目標電腦門鈴；偽造的欄位不會帶進去", async () => {
  const { deps, calls, rings } = fakeDeps();
  const r = await requestPartnerOp(deps, "P", { ...OK, requested_by: "偽造", p_actor: "偽造" }, USER);
  assertEquals(r, { status: 200, body: { id: "11111111-1111-1111-1111-111111111111" } });
  assertEquals(calls, [{ fn: "asn_relay_partner_op", args: { p_actor: "P", p_signed_user: USER, p_node: "H", p_name: "小文", p_op: "close", p_new_name: null, p_model: null, p_note: null } }]);
  assertEquals(rings, ["bell-H"]);
});

const PID = "p_0123456789abcdef0123";

Deno.test("parsePartnerOp：收夥伴編號（名字可不帶）；沒帶編號時和以前一樣要有名字；編號格式不對整筆拒收", () => {
  const rest = { new_name: null, model: null, note: null };
  assertEquals(parsePartnerOp({ node: "H", partner_id: PID, op: "close" }), { node: "H", name: null, partner_id: PID, op: "close", ...rest });
  assertEquals(parsePartnerOp({ ...OK, partner_id: PID }), { ...OK, partner_id: PID, ...rest });
  // 帶了編號時名字不合格就不傳下去（資料庫本來就不看）
  assertEquals(parsePartnerOp({ node: "H", name: "a\nb", partner_id: PID, op: "info" }), { node: "H", name: null, partner_id: PID, op: "info", ...rest });
  for (const empty of [undefined, null, ""]) {
    assertEquals(parsePartnerOp({ ...OK, partner_id: empty }), { ...OK, ...rest });
    assertEquals(parsePartnerOp({ node: "H", partner_id: empty, op: "close" }), { error: "bad_request" });
  }
  for (const bad of ["p_1", "p_0123456789ABCDEF0123", `${PID}0`, 5, ["x"], {}]) {
    assertEquals(parsePartnerOp({ ...OK, partner_id: bad }), { error: "bad_request" }, String(bad));
  }
});

Deno.test("requestPartnerOp：有帶夥伴編號才多傳 p_partner_id", async () => {
  const { deps, calls } = fakeDeps();
  assertEquals((await requestPartnerOp(deps, "P", { node: "H", partner_id: PID, op: "close" }, USER)).status, 200);
  assertEquals(calls, [{ fn: "asn_relay_partner_op", args: { p_actor: "P", p_signed_user: USER, p_node: "H", p_name: null, p_op: "close", p_new_name: null, p_model: null, p_note: null, p_partner_id: PID } }]);
  await requestPartnerOp(deps, "P", OK, USER);
  assertEquals("p_partner_id" in calls[1].args, false);
});

Deno.test("#6995 parsePartnerOp：切換模型可以一起或只帶思考強度；這層只看格式，空的當沒帶，別的動作不留", () => {
  const base = { node: "H", name: "小文", op: "model" };
  const want: PartnerOpRequest = { ...base, op: "model", new_name: null, model: null, note: null };
  assertEquals(parsePartnerOp({ ...base, model: "opus", effort: "high" }), { ...want, model: "opus", effort: "high" });
  for (const model of [undefined, null, ""]) assertEquals(parsePartnerOp({ ...base, model, effort: "max" }), { ...want, effort: "max" });
  for (const effort of [undefined, null, ""]) {
    assertEquals(parsePartnerOp({ ...base, model: "opus", effort }), { ...want, model: "opus" });
    assertEquals(parsePartnerOp({ ...base, effort }), { error: "bad_model" });
  }
  assertEquals(parsePartnerOp({ ...base, effort: "ultra" }), { ...want, effort: "ultra" });
  for (const effort of ["x".repeat(17), "a b", "HIGH", 3, ["high"], {}]) assertEquals(parsePartnerOp({ ...base, model: "opus", effort }), { error: "bad_effort" });
  assertEquals(parsePartnerOp({ ...base, model: "a b", effort: "high" }), { error: "bad_model" });
  assertEquals(parsePartnerOp({ ...OK, effort: "HIGH" }), { ...OK, new_name: null, model: null, note: null });
});

Deno.test("#6995 requestPartnerOp：有帶思考強度才多傳 p_effort", async () => {
  const { deps, calls } = fakeDeps();
  await requestPartnerOp(deps, "P", { node: "H", name: "小文", op: "model", effort: "xhigh" }, USER);
  await requestPartnerOp(deps, "P", { node: "H", name: "小文", op: "model", model: "opus" }, USER);
  assertEquals(calls.map((c) => [c.args.p_model, c.args.p_effort, "p_effort" in c.args]), [[null, "xhigh", true], ["opus", undefined, false]]);
});

Deno.test("requestPartnerOp：帶夥伴編號喚醒、資料庫回 name_taken → 409 name_taken 原樣轉回，不敲門鈴", async () => {
  const { deps, rings } = fakeDeps(() => ({ error: "name_taken" }));
  const r = await requestPartnerOp(deps, "P", { node: "H", partner_id: PID, op: "resume" }, USER);
  assertEquals(r, { status: 409, body: { error: "name_taken", detail: partnerOpErrorText("name_taken") } });
  assertEquals(rings, []);
});

Deno.test("requestPartnerOp：資料庫拒絕時對應狀態碼與中文說明，不敲門鈴", async () => {
  for (const [code, status] of [["forbidden", 403], ["protected", 403], ["not_found", 404], ["no_launcher", 409], ["busy", 409], ["name_taken", 409], ["rate_limited", 429], ["bad_name", 400], ["already_online", 409], ["no_session", 409], ["device_offline", 409], ["not_claude", 409]] as const) {
    const { deps, rings } = fakeDeps(() => ({ error: code }));
    const r = await requestPartnerOp(deps, "P", OK, USER);
    assertEquals([r.status, r.body.error], [status, code]);
    assert(typeof r.body.detail === "string" && r.body.detail.length > 0 && !/[A-Za-z]{4,}/.test(r.body.detail), `純中文：${r.body.detail}`);
    assertEquals(rings, []);
  }
  assertEquals(partnerOpErrorText("???"), "操作失敗");
  const { deps, calls } = fakeDeps();
  assertEquals((await requestPartnerOp(deps, "P", { ...OK, op: "kill" }, USER)).status, 400);
  assertEquals(calls, []);
});

Deno.test("listPartnerOps：ids 要是 1～20 個 uuid；回資料庫給的 ops", async () => {
  const { deps, calls } = fakeDeps(() => ({ ops: [{ id: ID }] }));
  assertEquals(await listPartnerOps(deps, "P", [ID], USER), { status: 200, body: { ops: [{ id: ID }] } });
  assertEquals(calls[0], { fn: "asn_relay_partner_ops", args: { p_actor: "P", p_signed_user: USER, p_ids: [ID] } });
  assertEquals((await listPartnerOps(deps, "P", `${ID},${ID}`, USER)).status, 200);
  for (const bad of [[], undefined, "nope", ["x"], Array(21).fill(ID), [5]]) assertEquals((await listPartnerOps(deps, "P", bad, USER)).status, 400);
  assertEquals((await listPartnerOps(deps, "P", Array(20).fill(ID), USER)).status, 200);
});

Deno.test("節點動作：pending／result 只帶自己的節點；result 狀態與 id 要對，超過 4KB 拒絕", async () => {
  const { deps, calls } = fakeDeps(({ fn }) => (fn === "asn_relay_partner_op_pending" ? [{ id: "x" }] : { ok: true }));
  assertEquals(await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_pending", { node: "W" }), { status: 200, body: { ops: [{ id: "x" }] } });
  const ok = await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_result", { id: ID, status: "ok", detail: "完成", result: { pid: 1 }, node: "W" });
  assertEquals(ok.status, 200);
  assertEquals((await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_result", { id: ID, status: "taken" })).status, 400);
  // 中途回報階段：只收固定格式，節點取自金鑰
  const stage = await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_progress", { id: ID, detail: "stage:handoff", node: "W" });
  assertEquals(stage, { status: 200, body: { ok: true } });
  assertEquals(calls[calls.length - 1], { fn: "asn_relay_partner_op_progress", args: { p_node: "H", p_id: ID, p_detail: "stage:handoff" } });
  // #1908：階段代號可帶件數
  assertEquals((await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_progress", { id: ID, detail: "stage:agents:3" })).status, 200);
  for (const bad of ["請前任寫交接", "stage:", "stage:Handoff", "stage:a b", "stage:agents:", "stage:agents:x", "stage:agents:1234", "stage:agents:3:4", 5, null]) assertEquals((await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_progress", { id: ID, detail: bad })).status, 400, String(bad));
  assertEquals((await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_progress", { id: "nope", detail: "stage:x" })).status, 400);
  assertEquals((await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_result", { id: "nope", status: "ok" })).status, 400);
  const before = calls.length;
  const big = await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_result", { id: ID, status: "ok", result: { x: "字".repeat(1400) } });
  assertEquals([big.status, big.body.error], [400, "bad_request"]);
  assertEquals((await handleNodePartnerOpAction(deps, { id: "H" }, "partner_op_result", { id: ID, status: "ok", result: [1] })).status, 400);
  assertEquals(calls.length, before, "超過上限不碰資料庫");
  assertEquals(calls[0], { fn: "asn_relay_partner_op_pending", args: { p_node: "H" } });
  assertEquals(calls[1], { fn: "asn_relay_partner_op_result", args: { p_node: "H", p_id: ID, p_status: "ok", p_detail: "完成", p_result: { pid: 1 } } });
  assertEquals((await handleNodePartnerOpAction(deps, { id: "H" }, "nope", {})).status, 404);
});

Deno.test("sanitizeResult：空值放行、物件限 4096 位元組（以位元組不是字數算）", () => {
  assertEquals(sanitizeResult(undefined), null);
  assertEquals(sanitizeResult({ a: 1 }), { a: 1 });
  assertEquals(sanitizeResult({ a: "字".repeat(1400) }), { error: "bad_request" });   // 4200 位元組
  assertEquals(sanitizeResult("x"), { error: "bad_request" });
});

Deno.test("資料庫錯誤變 500，不洩漏細節", async () => {
  const deps: LaunchDeps = { rpc: () => Promise.resolve({ data: null, error: { message: "secret" } }), ring: () => Promise.resolve() };
  const r = await requestPartnerOp(deps, "P", OK, USER);
  assertEquals([r.status, r.body.error], [500, "internal"]);
  assert(!JSON.stringify(r.body).includes("secret"));
});

Deno.test("#1917 換班帶「要先寫交接」：只有 true 才往下傳，別的動作不收；沒帶就和以前一樣", async () => {
  const H = { node: "H", partner_id: PID, op: "handover" };
  assertEquals((parsePartnerOp({ ...H, with_handoff: true }) as { with_handoff?: true }).with_handoff, true);
  for (const v of [false, "true", 1, null]) assertEquals("with_handoff" in parsePartnerOp({ ...H, with_handoff: v }), false);
  assertEquals("with_handoff" in parsePartnerOp({ ...H, op: "new_chat", with_handoff: true }), false);
  const { deps, calls } = fakeDeps(() => ({ id: "1", bell_topic: "bell-H" }));
  await requestPartnerOp(deps, "P", { ...H, with_handoff: true }, USER);
  await requestPartnerOp(deps, "P", H, USER);
  assertEquals(calls.map((c) => c.args.p_model), ["with_handoff", null]);
});
