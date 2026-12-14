// 帳號回報帶剩餘額度（#228）：執行 cd supabase/functions && deno test -A _shared/account_switch_quota_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { handleAcctAction, parseReport } from "./account_switch.ts";

const AT = "2026-10-24T11:55:00.000Z";
const C = { vendor: "claude" as const, email: "a@x.test", plan: "max", current: true };

Deno.test("額度欄位：合格就保留（百分比取整），舊用戶端不帶就維持原樣", () => {
  const r = parseReport({ accounts: [{ ...C, five_hour_pct: 61.6, weekly_pct: 80, reset_at: "2026-10-24T15:00:00Z", at: AT }, C] })!;
  assertEquals(r[0], { ...C, five_hour_pct: 62, weekly_pct: 80, reset_at: "2026-10-24T15:00:00.000Z", at: AT });
  assertEquals(r[1], C, "沒帶額度的列不多出任何欄位");
});

Deno.test("額度欄位不合格只丟額度，不拖累整份帳號回報", () => {
  for (const bad of [
    { five_hour_pct: 101, at: AT }, { five_hour_pct: -1, at: AT }, { five_hour_pct: "50", at: AT }, { five_hour_pct: NaN, at: AT },
    { five_hour_pct: 50 }, { five_hour_pct: 50, at: "不是時間" }, { weekly_pct: 50, at: "2099-01-01T00:00:00Z" },
  ]) {
    const r = parseReport({ accounts: [{ ...C, ...bad }] });
    assert(r, JSON.stringify(bad));
    assertEquals(r![0], C, JSON.stringify(bad));
  }
  const half = parseReport({ accounts: [{ ...C, five_hour_pct: 30, weekly_pct: 500, reset_at: "壞掉", at: AT }] })!;
  assertEquals(half[0], { ...C, five_hour_pct: 30, at: AT }, "壞的欄位單獨丟掉，好的留著");
});

Deno.test("額度只收 Claude；Codex 帶了也丟掉", () => {
  const r = parseReport({ accounts: [{ vendor: "codex", email: "c@x.test", plan: "plus", current: true, five_hour_pct: 5, at: AT }] })!;
  assertEquals(r[0], { vendor: "codex", email: "c@x.test", plan: "plus", current: true });
});

Deno.test("守門：權杖類欄位不會跟著額度進後台", () => {
  const r = parseReport({ accounts: [{ ...C, five_hour_pct: 10, at: AT, accessToken: "SECRET", refresh_token: "SECRET", token: "SECRET" }] })!;
  assert(!JSON.stringify(r).includes("SECRET"));
  assertEquals(Object.keys(r[0]).sort(), ["at", "current", "email", "five_hour_pct", "plan", "vendor"]);
});

Deno.test("acct_report 把整理過的額度交給資料庫函式", async () => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const deps = { rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data: { ok: true, count: 1 }, error: null }); }, ring: () => Promise.resolve() };
  await handleAcctAction(deps, { id: "W" }, "acct_report", { accounts: [{ ...C, five_hour_pct: 40, at: AT }] });
  assertEquals(calls[0].args.p_accounts, [{ ...C, five_hour_pct: 40, at: AT }]);
});

Deno.test("兩條各自的重置時間（#374）：合格就保留，只在那條百分比也在時才留；壞的單獨丟掉；交給舊函式", async () => {
  const r = parseReport({ accounts: [{ ...C, five_hour_pct: 40, weekly_pct: 70, reset_at: "2026-10-24T15:00:00Z", five_reset_at: "2026-10-24T15:00:00Z", week_reset_at: "2026-10-30T06:00:00Z", at: AT }] })!;
  assertEquals(r[0], { ...C, five_hour_pct: 40, weekly_pct: 70, reset_at: "2026-10-24T15:00:00.000Z", five_reset_at: "2026-10-24T15:00:00.000Z", week_reset_at: "2026-10-30T06:00:00.000Z", at: AT });
  const only5 = parseReport({ accounts: [{ ...C, five_hour_pct: 40, five_reset_at: "壞掉", week_reset_at: "2026-10-30T06:00:00Z", at: AT }] })!;
  assertEquals(only5[0], { ...C, five_hour_pct: 40, at: AT }, "壞的丟掉；沒有每週百分比就不留每週的重置時間");
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const deps = { rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data: { ok: true, count: 1 }, error: null }); }, ring: () => Promise.resolve() };
  await handleAcctAction(deps, { id: "W" }, "acct_report", { accounts: [{ ...C, weekly_pct: 70, week_reset_at: "2026-10-30T06:00:00Z", at: AT }] });
  assertEquals(calls[0].fn, "asn_relay_acct_report");
  assertEquals(calls[0].args.p_accounts, [{ ...C, weekly_pct: 70, week_reset_at: "2026-10-30T06:00:00.000Z", at: AT }]);
});

// ===== 額度讀不到的原因（#3196）：quota_fail／quota_ok_at =====
// 只有「這台目前登入的那個 Claude 帳號」那一列、額度讀不到時才帶；沒帶就是恢復（資料庫每次整列覆寫，欄位自然消失）。
const OK_AT = new Date(Date.now() - 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");

Deno.test("quota_fail：四個值都收；quota_ok_at 跟著收（UTC 到秒）；其他欄位不受影響", () => {
  for (const f of ["timeout", "rate_limited", "login_expired", "unavailable"] as const) {
    const r = parseReport({ accounts: [{ ...C, login_failed: true, sub_state: "lapsed", quota_fail: f, quota_ok_at: OK_AT }] })!;
    assertEquals(r[0], { ...C, login_failed: true, sub_state: "lapsed", quota_fail: f, quota_ok_at: OK_AT }, f);
  }
  const noOk = parseReport({ accounts: [{ ...C, quota_fail: "timeout" }] })!;
  assertEquals(noOk[0], { ...C, quota_fail: "timeout" }, "quota_ok_at 選填，沒帶就不輸出");
});

Deno.test("quota_fail：不帶就不輸出（舊用戶端與恢復後的回報，列與改之前逐欄相同）", () => {
  const r = parseReport({ accounts: [C, { ...C, email: "b@x.test", quota_fail: null, quota_ok_at: null }] })!;
  assertEquals(r[0], C);
  assertEquals(r[1], { ...C, email: "b@x.test" }, "帶 null 等於沒帶");
  assert(!("quota_fail" in r[0]) && !("quota_ok_at" in r[0]));
});

Deno.test("quota_fail：值不合法只丟這個欄位（連帶丟 quota_ok_at），整列照收、不退回", () => {
  for (const bad of ["Timeout", "TIMEOUT", "expired", "", " timeout", "timeout ", 1, true, {}, ["timeout"], "rate-limited"]) {
    const r = parseReport({ accounts: [{ ...C, quota_fail: bad, quota_ok_at: OK_AT }] });
    assert(r, JSON.stringify(bad));
    assertEquals(r![0], C, JSON.stringify(bad));
  }
});

Deno.test("quota_ok_at：格式不對或不合理只丟這個欄位，quota_fail 照留；沒有 quota_fail 時單獨一個 quota_ok_at 也丟", () => {
  const future = new Date(Date.now() + 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  for (const bad of ["2026-12-09", "2026-12-09T10:00:00", "2026-12-09T10:00:00.123Z", "2026-12-09T10:00:00+08:00", "2026-02-30T08:00:00Z", "2019-12-31T23:59:59Z", future, "abc", "", 1765274400000, true, {}]) {
    const r = parseReport({ accounts: [{ ...C, quota_fail: "unavailable", quota_ok_at: bad }] });
    assert(r, JSON.stringify(bad));
    assertEquals(r![0], { ...C, quota_fail: "unavailable" }, JSON.stringify(bad));
  }
  const only = parseReport({ accounts: [{ ...C, quota_ok_at: OK_AT }] })!;
  assertEquals(only[0], C, "沒有 quota_fail 就沒有「最後成功」可講");
});

Deno.test("quota_fail：只收 Claude；Codex、Grok 帶了也丟掉；壞的欄位不拖累同份回報的其他帳號", () => {
  const r = parseReport({ accounts: [
    { vendor: "codex", email: "c@x.test", plan: "plus", current: true, quota_fail: "timeout", quota_ok_at: OK_AT },
    { vendor: "grok", email: "g@x.test", plan: "", current: false, quota_fail: "timeout" },
    { ...C, quota_fail: "rate_limited", quota_ok_at: OK_AT },
    { ...C, email: "b@x.test", quota_fail: "壞掉" },
  ] })!;
  assertEquals(r.length, 4);
  assertEquals(r[0], { vendor: "codex", email: "c@x.test", plan: "plus", current: true });
  assertEquals(r[1], { vendor: "grok", email: "g@x.test", plan: "", current: false });
  assertEquals(r[2], { ...C, quota_fail: "rate_limited", quota_ok_at: OK_AT });
  assertEquals(r[3], { ...C, email: "b@x.test" });
});

Deno.test("acct_report：quota_fail／quota_ok_at 原樣交給兩支寫入函式；壞值丟掉、仍回成功不帶 dropped", async () => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const deps = { rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data: { ok: true, count: 2 }, error: null }); }, ring: () => Promise.resolve() };
  const bad = { ...C, email: "b@x.test", current: false, quota_fail: "不合法", quota_ok_at: "壞掉" };
  const r = await handleAcctAction(deps, { id: "W" }, "acct_report", { accounts: [{ ...C, quota_fail: "timeout", quota_ok_at: OK_AT }, bad] });
  assertEquals(r, { status: 200, body: { ok: true, count: 2 } }, "不是 400、也沒有 dropped（整列沒丟）");
  const want = [{ ...C, quota_fail: "timeout", quota_ok_at: OK_AT }, { ...C, email: "b@x.test", current: false }];
  assertEquals(calls.find((c) => c.fn === "asn_relay_acct_report")!.args.p_accounts, want);
  assertEquals(calls.find((c) => c.fn === "asn_relay_acct_roster_report")!.args.p_accounts, want);
});
