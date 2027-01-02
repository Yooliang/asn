import { assertEquals } from "jsr:@std/assert@1";
import { handlePartnerSync, parsePartnerSync, type RpcFn } from "./partners.ts";
import { parsePartnerUsage } from "./partner_usage.ts";

// #2708 用量列：夥伴同步多帶 usage，主函式成功後附帶寫入；任何失敗都不能影響夥伴同步

const S1 = "sess-0001-aaaa";
const S2 = "sess-0002-bbbb";
const row = (session_id = S1, extra: Record<string, unknown> = {}) => ({
  session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra,
});
const WINDOWS = [{ name: "甲", session_id: S1 }];

/** 記下每一次呼叫；用量函式的回應可指定 */
function fakeRpc(usageReply: { data: unknown; error: unknown } | "throw" = { data: { ok: true, written: 1, unchanged: 0 }, error: null }) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc: RpcFn = (fn, args) => {
    calls.push([fn, args]);
    if (fn === "asn_relay_partner_usage_put") {
      if (usageReply === "throw") return Promise.reject(new Error("boom"));
      return Promise.resolve(usageReply);
    }
    return Promise.resolve({ data: { partners: [{ name: "甲", partner_id: "p_" + "a".repeat(20) }] }, error: null });
  };
  return { rpc, calls };
}
const SYNC_OK = { status: 200, body: { ok: true, partners: [{ name: "甲", partner_id: "p_" + "a".repeat(20) }] } };

Deno.test("parsePartnerUsage：白名單只留七個欄位；數字取整；壞的一列只丟那一列", () => {
  const r = parsePartnerUsage([
    { ...row(S1), extra: "x", node: "別人" },
    5, null, [], "x",
    row("!!"), row(S2, { new_tokens: -1 }), row(S2, { output_tokens: "7" }), row(S2, { cache_read_tokens: null }),
    row(S2, { sub_tokens: Infinity }), row(S2, { compact: 100001 }), row(S2, { age_s: 604801 }), row(S2, { new_tokens: 1e12 + 1 }),
    { ...row(S2), age_s: undefined },
    row(S2, { new_tokens: 7.9, age_s: 1.5 }),
  ]);
  assertEquals(r, [row(S1), row(S2, { new_tokens: 7, age_s: 1 })]);
  assertEquals(Object.keys(r![0]).sort(), ["age_s", "cache_read_tokens", "compact", "new_tokens", "output_tokens", "session_id", "sub_tokens"]);
});

// #2728 自動交接次數 compact_limit：可選欄位，範圍與設定頁一致（2～10 的整數）；不合格式只是這一欄當沒有，不丟那一列
Deno.test("parsePartnerUsage：compact_limit 沒給＝不帶這個鍵；合格的原樣留下；邊界最小值 2、最大值 10 各一", () => {
  const r = parsePartnerUsage([row(S1), row(S2, { compact_limit: 3 })])!;
  assertEquals(r, [row(S1), row(S2, { compact_limit: 3 })]);
  assertEquals("compact_limit" in r[0], false, "沒給就不帶鍵（與以前的列完全相同）");
  assertEquals(r[1].compact_limit, 3);
  for (const n of [2, 10]) assertEquals(parsePartnerUsage([row(S1, { compact_limit: n })])![0].compact_limit, n, `邊界 ${n}`);
  for (const n of [4, 5, 6, 7, 8, 9]) assertEquals(parsePartnerUsage([row(S1, { compact_limit: n })])![0].compact_limit, n);
  assertEquals(Object.keys(parsePartnerUsage([row(S1, { compact_limit: 5 })])![0]).sort(),
    ["age_s", "cache_read_tokens", "compact", "compact_limit", "new_tokens", "output_tokens", "session_id", "sub_tokens"]);
  // 5.0 在 JSON 與 JS 都是整數 5
  assertEquals(parsePartnerUsage(JSON.parse(`[{"session_id":"${S1}","new_tokens":1,"output_tokens":2,"cache_read_tokens":3,"sub_tokens":4,"compact":5,"age_s":6,"compact_limit":5.0}]`))![0].compact_limit, 5);
});

Deno.test("parsePartnerUsage：compact_limit 不合格式（超出一格、小數、字串、負數、NaN、無限大、null、布林、物件、陣列）＝當沒有；那一列照收、其他用量照留、不帶這個鍵", () => {
  const bad: unknown[] = [1, 11, 0, 100, -3, -2, 2.5, 9.99, 1.9999, 10.0001, "5", "", "abc", NaN, Infinity, -Infinity, null, undefined, true, false, {}, [], [5], { n: 5 }, 1e3, 5e-1];
  const r = parsePartnerUsage([row(S1), ...bad.map((compact_limit) => row(S2, { compact_limit }))])!;
  assertEquals(r.length, 1 + bad.length, "沒有任何一列因為 compact_limit 壞而被丟");
  for (const x of r) {
    assertEquals(x.new_tokens, 1000); assertEquals(x.output_tokens, 200); assertEquals(x.cache_read_tokens, 5000);
    assertEquals(x.sub_tokens, 300); assertEquals(x.compact, 2); assertEquals(x.age_s, 30);
    assertEquals("compact_limit" in x, false);
  }
  assertEquals(r, [row(S1), ...bad.map(() => row(S2))]);
  // 只有 compact_limit 壞、沒有別的壞處：整份仍然是有用量（不是 null）
  assertEquals(parsePartnerUsage([row(S1, { compact_limit: "x" })]), [row(S1)]);
  // 別的欄位壞照舊丟那一列，不被 compact_limit 好就救回來
  assertEquals(parsePartnerUsage([row(S1, { compact_limit: 3, new_tokens: -1 }), row(S2, { compact_limit: 3 })]), [row(S2, { compact_limit: 3 })]);
});

Deno.test("parsePartnerUsage：compact 缺欄位或 null＝這次不知道，那一列照收、compact 帶 null（#2716）；壞數字照舊丟那一列", () => {
  const { compact: _omit, ...noCompact } = row(S2);
  const r = parsePartnerUsage([row(S1), noCompact, row(S2, { compact: null }), row(S2, { compact: undefined })]);
  assertEquals(r, [row(S1), row(S2, { compact: null }), row(S2, { compact: null }), row(S2, { compact: null })]);
  assertEquals(parsePartnerUsage([noCompact]), [row(S2, { compact: null })]);
  for (const bad of [-1, 100001, "2", true, {}, [], NaN]) assertEquals(parsePartnerUsage([row(S1, { compact: bad })]), null, JSON.stringify(bad));
});

Deno.test("parsePartnerUsage：login 只收 plan、key（#1918）；缺或別的值＝不帶這個鍵、那一列照收", () => {
  assertEquals(parsePartnerUsage([row(S1, { login: "plan" }), row(S2, { login: "key", compact_none: true })])!.map((r) => r.login), ["plan", "key"]);
  for (const bad of [undefined, null, "", "PLAN", "oauth", true, 1, ["plan"]]) {
    const r = parsePartnerUsage([row(S1, { login: bad })])!;
    assertEquals(r.length, 1);
    assertEquals("login" in r[0], false);
  }
});

Deno.test("parsePartnerUsage：custom_config 只收布林（#2716）；缺或不是布林＝不帶這個鍵、那一列照收", () => {
  assertEquals(parsePartnerUsage([row(S1, { custom_config: true }), row(S2, { custom_config: false })]), [row(S1, { custom_config: true }), row(S2, { custom_config: false })]);
  for (const bad of [undefined, null, "true", 1, 0, {}, []]) {
    const r = parsePartnerUsage([row(S1, { custom_config: bad })])!;
    assertEquals(r, [row(S1)], JSON.stringify(bad));
    assertEquals("custom_config" in r[0], false);
  }
});

Deno.test("parsePartnerUsage：不是陣列、超過 100 列、沒有任何好列＝沒有用量（null）；剛好 100 列收", () => {
  for (const v of [undefined, null, "x", {}, 5, [], [5, null]]) assertEquals(parsePartnerUsage(v), null, JSON.stringify(v));
  assertEquals(parsePartnerUsage(Array.from({ length: 101 }, () => row())), null);
  assertEquals(parsePartnerUsage(Array.from({ length: 100 }, () => row()))!.length, 100);
});

Deno.test("parsePartnerSync：usage 通過白名單進到結果；沒帶、壞掉時結果沒有 usage 這個鍵（與以前完全相同）", () => {
  const withUsage = parsePartnerSync({ windows: WINDOWS, usage: [row(S1), row("!!")] })!;
  assertEquals(withUsage.usage, [row(S1)]);
  for (const usage of [undefined, "x", [], [5], { 0: row() }]) {
    const r = parsePartnerSync({ windows: WINDOWS, usage })!;
    assertEquals("usage" in r, false, JSON.stringify(usage));
  }
  assertEquals(parsePartnerSync({ windows: WINDOWS }), { windows: [{ name: "甲", session_id: S1, engine: null, model: null }], dropped: [], released: [] });
});

Deno.test("handlePartnerSync：送了 usage，後台真的收到呼叫（節點取自 me.id、列是白名單整理後的）", async () => {
  const { rpc, calls } = fakeRpc();
  const r = await handlePartnerSync({ rpc }, { id: "T" }, { node: "別人", windows: WINDOWS, usage: [{ ...row(S1), node: "別人", junk: 1 }, row("!!")] });
  assertEquals(r, SYNC_OK);
  assertEquals(calls.map((c) => c[0]), ["asn_relay_partner_sync", "asn_relay_partner_usage_put"]);
  assertEquals(calls[1][1], { p_node: "T", p_rows: [row(S1)] });
});

Deno.test("handlePartnerSync：compact_limit 隨用量列原樣轉交資料庫函式（合格的帶著、不合格的那一欄拿掉但那一列照送）", async () => {
  const { rpc, calls } = fakeRpc();
  const r = await handlePartnerSync({ rpc }, { id: "T" }, { windows: WINDOWS, usage: [row(S1, { compact_limit: 3 }), row(S2, { compact_limit: 11 }), row("sess-0003-cccc", { compact_limit: "x" }), row("sess-0004-dddd")] });
  assertEquals(r, SYNC_OK);
  assertEquals(calls.map((c) => c[0]), ["asn_relay_partner_sync", "asn_relay_partner_usage_put"]);
  assertEquals(calls[1][1], { p_node: "T", p_rows: [row(S1, { compact_limit: 3 }), row(S2), row("sess-0003-cccc"), row("sess-0004-dddd")] });
});

Deno.test("順序保證一：舊版電腦不送 usage ＝ 只打夥伴同步一次、回應與以前相同", async () => {
  const { rpc, calls } = fakeRpc();
  const r = await handlePartnerSync({ rpc }, { id: "T" }, { windows: WINDOWS });
  assertEquals(r, SYNC_OK);
  assertEquals(calls.map((c) => c[0]), ["asn_relay_partner_sync"]);
  // usage 全是壞列也不打
  const again = fakeRpc();
  await handlePartnerSync({ rpc: again.rpc }, { id: "T" }, { windows: WINDOWS, usage: [5, row("!!")] });
  assertEquals(again.calls.length, 1);
});

Deno.test("順序保證二：新電腦先上、後台還沒有這支函式 ＝ 夥伴同步照常回成功，只記警告", async () => {
  const warns: unknown[][] = [];
  const old = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a); };
  try {
    for (const err of [{ code: "PGRST202", message: "Could not find the function" }, { code: "42883", message: "x" }, { message: "別的錯誤" }]) {
      const { rpc, calls } = fakeRpc({ data: null, error: err });
      const r = await handlePartnerSync({ rpc }, { id: "T" }, { windows: WINDOWS, usage: [row()] });
      assertEquals(r, SYNC_OK, JSON.stringify(err));
      assertEquals(calls.length, 2);
    }
    assertEquals(warns.length, 3);
  } finally { console.warn = old; }
});

Deno.test("附帶寫入失敗（丟例外、後台拒收、丟了幾列）都不擋夥伴同步，且警告不含用量內容", async () => {
  const warns: unknown[][] = [];
  const old = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a); };
  try {
    for (const reply of ["throw", { data: { error: "not_found" }, error: null }, { data: { ok: true, dropped: 1, dropped_reasons: ["no_partner"] }, error: null }] as const) {
      const { rpc } = fakeRpc(reply);
      assertEquals(await handlePartnerSync({ rpc }, { id: "T" }, { windows: WINDOWS, usage: [row()] }), SYNC_OK);
    }
    assertEquals(warns.length, 3);
    assertEquals(JSON.stringify(warns).includes("5000"), false, "警告裡沒有 token 數字");
  } finally { console.warn = old; }
});

Deno.test("主函式沒成功就不寫用量（格式錯 400、資料庫錯 500）", async () => {
  const bad = fakeRpc();
  assertEquals((await handlePartnerSync({ rpc: bad.rpc }, { id: "T" }, { windows: "x", usage: [row()] })).status, 400);
  assertEquals(bad.calls.length, 0);
  const calls: string[] = [];
  const failing: RpcFn = (fn) => { calls.push(fn); return Promise.resolve({ data: null, error: { message: "x" } }); };
  const origErr = console.error;
  console.error = () => {};
  try {
    assertEquals((await handlePartnerSync({ rpc: failing }, { id: "T" }, { windows: WINDOWS, usage: [row()] })).status, 500);
  } finally { console.error = origErr; }
  assertEquals(calls, ["asn_relay_partner_sync"]);
});

Deno.test("parsePartnerUsage：compact_none 為真＝沒有壓縮可讀，不帶 compact 與 compact_limit（#5083）", () => {
  const r = parsePartnerUsage([row(S1, { compact: null, compact_limit: 3, compact_none: true })])!;
  assertEquals(r[0].compact_none, true);
  assertEquals("compact" in r[0], false);
  assertEquals("compact_limit" in r[0], false);
  const old = parsePartnerUsage([row(S1, { compact: null })])!;
  assertEquals(old[0].compact, null);
  assertEquals("compact_none" in old[0], false);
  const notBool = parsePartnerUsage([row(S1, { compact_none: "true" })])!;
  assertEquals(notBool[0].compact, 2);
  assertEquals("compact_none" in notBool[0], false);
});
