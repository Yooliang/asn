// 執行：SUPABASE_URL=http://x SUPABASE_SERVICE_ROLE_KEY=x deno test -A supabase/functions/_shared/usage_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { LaunchDeps } from "./launch.ts";
import { handleUsageAction, parseUsageList, parseUsageReport, USAGE_REPORT_MAX } from "./usage.ts";

const NOW = Date.parse("2026-10-24T12:30:00Z");
const row = (hour = "2026-10-24T11:00:00Z", extra: Record<string, unknown> = {}) => ({
  hour, input_tokens: 10, cache_read_tokens: 20, cache_creation_tokens: 30, output_tokens: 40, tasks_ok: 1, tasks_failed: 0, rounds: 2, ...extra,
});

type Call = { fn: string; args: Record<string, unknown> };
function fakeDeps(answer: (c: Call) => unknown = () => ({ ok: true, saved: 1 })) {
  const calls: Call[] = [];
  const deps: LaunchDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: answer({ fn, args }), error: null });
    },
    ring: () => Promise.resolve(),
  };
  return { deps, calls };
}

Deno.test("parseUsageReport：正常資料通過，hour 正規化，多餘欄位（含 node）丟掉", () => {
  const r = parseUsageReport({ rows: [row("2026-10-24T11:00:00+00:00", { node: "別人", evil: 1 })] }, NOW);
  assert("rows" in r);
  assertEquals(r.rows[0], row("2026-10-24T11:00:00.000Z"));
});

Deno.test("parseUsageReport：名單層級（不是物件、rows 缺少／空／不是陣列）照舊整份 bad_request", () => {
  const bad = (b: unknown) => assertEquals(parseUsageReport(b, NOW), { error: "bad_request" });
  bad(null);
  bad([row()]);
  bad({});
  bad({ rows: [] });
  bad({ rows: "x" });
});

Deno.test("parseUsageReport：一列壞只丟那一列，原因代碼依原順序、不含原文（#2512）", () => {
  const lacking: Record<string, unknown> = row();
  delete lacking.rounds;
  const cases: Array<[unknown, string]> = [
    [null, "not_object"], ["x", "not_object"], [[1], "not_object"], [5, "not_object"],
    [row("2026-10-24T11:30:00Z"), "bad_hour"], // 非整點
    [row("not-a-time"), "bad_hour"],
    [row("2019-12-31T23:00:00Z"), "bad_hour"], // 太舊
    [row("2026-10-24T14:00:00Z"), "bad_hour"], // 太未來
    [row(undefined, { hour: 5 }), "bad_hour"],
    [row("2026-10-24T11:00:00Z" + " ".repeat(30)), "bad_hour"], // 太長
    [row(undefined, { input_tokens: -1 }), "bad_count"],
    [row(undefined, { rounds: 1.5 }), "bad_count"],
    [row(undefined, { tasks_ok: "3" }), "bad_count"],
    [row(undefined, { output_tokens: 1e15 }), "bad_count"],
    [lacking, "bad_count"],
    [row("not-a-time", { rounds: -1 }), "bad_hour"], // 兩樣都壞：先判 hour
  ];
  for (const [bad, reason] of cases) {
    const r = parseUsageReport({ rows: [row("2026-10-24T10:00:00Z"), bad, row("2026-10-24T09:00:00Z")] }, NOW);
    assert("rows" in r, JSON.stringify(bad));
    assertEquals(r.rows.map((x) => x.hour), ["2026-10-24T10:00:00.000Z", "2026-10-24T09:00:00.000Z"], JSON.stringify(bad));
    assertEquals(r.dropped, [reason], JSON.stringify(bad));
  }
  const multi = parseUsageReport({ rows: [null, row(undefined, { rounds: -1 }), row("2026-10-24T11:30:00Z")] }, NOW);
  assert("rows" in multi);
  assertEquals([multi.rows.length, multi.dropped], [0, ["not_object", "bad_count", "bad_hour"]]);
  const ok = parseUsageReport({ rows: [row()] }, NOW);
  assert("rows" in ok);
  assertEquals(ok.dropped, []);
});

Deno.test("parseUsageReport：最多 48 筆", () => {
  const mk = (n: number) => ({ rows: Array.from({ length: n }, (_, i) => row(new Date(NOW - 2 * 3600_000 - i * 3600_000 - (NOW % 3600_000)).toISOString())) });
  assert("rows" in parseUsageReport(mk(USAGE_REPORT_MAX), NOW));
  assertEquals(parseUsageReport(mk(USAGE_REPORT_MAX + 1), NOW), { error: "bad_request" });
});

Deno.test("parseUsageList：since 可省略；壞的擋下", () => {
  assertEquals(parseUsageList({}), { since: null });
  assertEquals(parseUsageList({ since: "2026-10-24T00:00:00Z" }), { since: "2026-10-24T00:00:00.000Z" });
  assertEquals(parseUsageList({ since: "xx" }), { error: "bad_request" });
});

Deno.test("usage_report：節點一律是金鑰所屬的自己，body 裡的 node 不採用", async () => {
  const { deps, calls } = fakeDeps();
  const r = await handleUsageAction(deps, { id: "T" }, "usage_report", { node: "別人", rows: [row()] }, NOW);
  assertEquals([r.status, r.body.ok], [200, true]);
  assertEquals(calls[0].fn, "asn_relay_usage_report");
  assertEquals(calls[0].args.p_node, "T");
});

Deno.test("usage_report：名單層級格式錯在打資料庫之前就 400；資料庫回 forbidden 對應 403", async () => {
  const a = fakeDeps();
  const r = await handleUsageAction(a.deps, { id: "T" }, "usage_report", { rows: [] }, NOW);
  assertEquals([r.status, r.body.error], [400, "bad_request"]);
  assertEquals(a.calls, []);
  const b = fakeDeps(() => ({ error: "forbidden" }));
  const f = await handleUsageAction(b.deps, { id: "T" }, "usage_report", { rows: [row()] }, NOW);
  assertEquals([f.status, f.body.error], [403, "forbidden"]);
});

Deno.test("usage_report：全好 → 回應只有 ok、saved（沒有 dropped 鍵）", async () => {
  const { deps } = fakeDeps(() => ({ ok: true, saved: 2 }));
  const r = await handleUsageAction(deps, { id: "T" }, "usage_report", { rows: [row(), row("2026-10-24T10:00:00Z")] }, NOW);
  assertEquals(r, { status: 200, body: { ok: true, saved: 2 } });
});

Deno.test("usage_report：一壞兩好 → 只送兩筆去資料庫、回成功＋dropped（#2512）", async () => {
  const { deps, calls } = fakeDeps(() => ({ ok: true, saved: 2 }));
  const r = await handleUsageAction(deps, { id: "T" }, "usage_report", { rows: [row(), row("2026-10-24T11:30:00Z"), row("2026-10-24T10:00:00Z")] }, NOW);
  assertEquals(r, { status: 200, body: { ok: true, saved: 2, dropped: 1, dropped_reasons: ["bad_hour"] } });
  assertEquals((calls[0].args.p_rows as unknown[]).length, 2);
});

Deno.test("usage_report：全部都壞 → 不打資料庫、回成功＋saved 0＋dropped", async () => {
  const { deps, calls } = fakeDeps();
  const r = await handleUsageAction(deps, { id: "T" }, "usage_report", { rows: [null, row(undefined, { rounds: -1 })] }, NOW);
  assertEquals(r, { status: 200, body: { ok: true, saved: 0, dropped: 2, dropped_reasons: ["not_object", "bad_count"] } });
  assertEquals(calls, []);
});

Deno.test("usage_report：合併資料庫回的 dropped（較新的資料庫與 Edge 規則有出入時也不漏）", async () => {
  const { deps } = fakeDeps(() => ({ ok: true, saved: 1, dropped: 1, dropped_reasons: ["bad_hour"] }));
  const r = await handleUsageAction(deps, { id: "T" }, "usage_report", { rows: [row(), row(undefined, { rounds: -1 }), row("2026-10-24T10:00:00Z")] }, NOW);
  assertEquals(r.body, { ok: true, saved: 1, dropped: 2, dropped_reasons: ["bad_count", "bad_hour"] });
});

Deno.test("usage_list：只問自己的、筆數上限 200、帶 since", async () => {
  const { deps, calls } = fakeDeps(() => ({ rows: [row()] }));
  const r = await handleUsageAction(deps, { id: "T" }, "usage_list", { since: "2026-10-23T00:00:00Z", node: "別人" }, NOW);
  assertEquals(r.status, 200);
  assertEquals(r.body.rows.length, 1);
  assertEquals(calls[0].args, { p_node: "T", p_since: "2026-10-23T00:00:00.000Z", p_limit: 200 });
  const big = fakeDeps(() => ({ rows: Array.from({ length: 300 }, () => row()) }));
  const r2 = await handleUsageAction(big.deps, { id: "T" }, "usage_list", {}, NOW);
  assertEquals(r2.body.rows.length, 200);
});

Deno.test("守門：index.ts 有接上 usage 動作，migration 有定義兩個函式與 RLS", async () => {
  const idx = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assert(idx.includes("USAGE_ACTIONS.has(action)") && idx.includes("handleUsageAction"));
  const sql = await Deno.readTextFile(new URL("../../migrations/20261024100000_node_usage_hourly.sql", import.meta.url));
  for (const s of ["relay.node_usage_hourly", "enable row level security", "asn_relay_usage_report", "asn_relay_usage_list", "primary key (node, hour)"]) assert(sql.includes(s), s);
});
