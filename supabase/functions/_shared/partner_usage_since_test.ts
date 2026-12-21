// 執行：SUPABASE_URL=http://x SUPABASE_SERVICE_ROLE_KEY=x deno test -A supabase/functions/_shared/
// #2731 用量列「重新起算」：partner_usage_since（寫法與 partner_archive_test.ts 同形）
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { LaunchDeps } from "./launch.ts";
import { handleNodePartnerOpAction, PARTNER_OP_ACTIONS, parsePartnerUsageSince, requestPartnerUsageSince } from "./partner_ops.ts";
import { WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

type Call = { fn: string; args: Record<string, unknown> };
function fakeDeps(answer: (c: Call) => unknown = () => ({ ok: true, since_at: "2026-12-05T08:00:00+00:00", since_total: 0 })) {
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
const PID = "p_0123456789abcdef0123";

Deno.test("沒有本人簽章：重新起算是 401，完全不打資料庫（直接呼叫與經分派都一樣）", async () => {
  const { deps, calls, rings } = fakeDeps();
  const a = await requestPartnerUsageSince(deps, "P", { node: "H", partner_id: PID }, null);
  assertEquals([a.status, a.body.error], [401, "unauthorized"]);
  const b = await handleNodePartnerOpAction(deps, { id: "P" }, "partner_usage_since", { node: "H", partner_id: PID }, null);
  assertEquals([b.status, b.body.error], [401, "unauthorized"]);
  const c = await handleNodePartnerOpAction(deps, { id: "P" }, "partner_usage_since", { node: "H", partner_id: PID });
  assertEquals(c.status, 401, "沒傳簽章參數也是 401");
  assertEquals(calls, []);
  assertEquals(rings, []);
});

Deno.test("parsePartnerUsageSince：node 與夥伴 ID 兩個都要有、格式要對；多餘的欄位一律丟掉；壞格式在進資料庫前擋下", () => {
  assertEquals(parsePartnerUsageSince({ node: "H", partner_id: PID }), { node: "H", partner_id: PID });
  assertEquals(parsePartnerUsageSince({ node: "H", partner_id: PID, name: "小文", archived: true, since_total: 99, p_signed_user: "x" }), { node: "H", partner_id: PID }, "只留 node 與 partner_id");
  for (const bad of [
    null, [], "x", 5, {},
    { node: "H" },
    { partner_id: PID },
    { node: "H", partner_id: "" },
    { node: "H", partner_id: null },
    { node: "H", partner_id: 5 },
    { node: "H", partner_id: "p_xyz" },
    { node: "H", partner_id: "P_0123456789abcdef0123" },
    { node: "H", partner_id: "p_0123456789ABCDEF0123" },
    { node: "H", partner_id: `${PID}x` },
    { node: "H", name: "小文" }, // 只帶名字不行：這個動作只認夥伴 ID
    { node: "a/b", partner_id: PID },
    { node: "", partner_id: PID },
    { node: 5, partner_id: PID },
  ]) assertEquals(parsePartnerUsageSince(bad as never), { error: "bad_request" }, JSON.stringify(bad));
});

Deno.test("重新起算：帶本人簽章呼叫資料庫函式（只送四個參數），不敲門鈴；成功回起算時間與 0", async () => {
  const { deps, calls, rings } = fakeDeps();
  const r = await requestPartnerUsageSince(deps, "P", { node: "H", partner_id: PID, extra: "丟掉", name: "不送" }, USER);
  assertEquals([r.status, r.body], [200, { ok: true, since_at: "2026-12-05T08:00:00+00:00", since_total: 0 }]);
  assertEquals(calls, [{ fn: "asn_relay_partner_usage_since", args: { p_actor: "P", p_signed_user: USER, p_node: "H", p_partner_id: PID } }]);
  assertEquals(rings, []);
  const viaAction = await handleNodePartnerOpAction(fakeDeps().deps, { id: "P" }, "partner_usage_since", { node: "H", partner_id: PID }, USER);
  assertEquals([viaAction.status, viaAction.body.ok], [200, true]);
});

Deno.test("重新起算：資料庫回的錯誤碼對應到 HTTP 狀態（沒有用量是 409）；格式不對不打資料庫", async () => {
  for (const [code, status] of [["forbidden", 403], ["not_found", 404], ["no_usage", 409], ["bad_request", 400]] as const) {
    const f = fakeDeps(() => ({ ok: false, error: code }));
    const x = await requestPartnerUsageSince(f.deps, "P", { node: "H", partner_id: PID }, USER);
    assertEquals([x.status, x.body.error], [status, code]);
    assertEquals(f.calls.length, 1);
    assert(typeof x.body.detail === "string" && x.body.detail.length > 0, "有給人看的說明");
  }
  const f = fakeDeps();
  const bad = await requestPartnerUsageSince(f.deps, "P", { node: "H", partner_id: "p_xyz" }, USER);
  assertEquals([bad.status, bad.body.error], [400, "bad_request"]);
  assertEquals(f.calls, []);
  // 資料庫呼叫本身出錯：回 500、不外洩內容
  const broken: LaunchDeps = { rpc: () => Promise.resolve({ data: null, error: { message: "secret detail" } }), ring: () => Promise.resolve() };
  const e = await requestPartnerUsageSince(broken, "P", { node: "H", partner_id: PID }, USER);
  assertEquals([e.status, e.body.error], [500, "internal"]);
  assert(!JSON.stringify(e.body).includes("secret detail"));
});

Deno.test("partner_usage_since 在後台的分派清單裡；網頁登入照丁版放行（#4397，擁有者 2026-12-21）；index.ts 與封存同一條簽章路線", async () => {
  assert(PARTNER_OP_ACTIONS.has("partner_usage_since"));
  assert(WEB_ALLOWED_ACTIONS.has("partner_usage_since"), "網頁放行");
  assert(!WEB_DENIED_ACTIONS.has("partner_usage_since"), "網頁不在禁止清單");
  const index = (await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url))).replace(/\r\n/g, "\n");
  assert(
    index.includes('const signedOp = (action === "partner_usage_since" || action === "partner_op" || action === "partner_ops" || action === "partner_archive") ? await signedUserId('),
    "只有這幾個動作會讀簽章標頭，partner_usage_since 在裡面",
  );
});
