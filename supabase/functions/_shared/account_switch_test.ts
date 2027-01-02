// 執行：cd supabase/functions && deno test -A _shared/
import { assert, assertEquals } from "jsr:@std/assert@1";
import { ACCT_ACTIONS, type AcctDeps, cleanEmail, handleAcctAction, parseReport, parseReportEntries, parseSwitch, parseUsableAt } from "./account_switch.ts";

type Call = { fn: string; args: Record<string, unknown> };
function fakeDeps(answer: (c: Call) => unknown = () => ({ id: "11111111-1111-1111-1111-111111111111", bell_topic: "bell-W" })) {
  const calls: Call[] = [];
  const rings: string[] = [];
  const deps: AcctDeps = {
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
const ID = "11111111-1111-1111-1111-111111111111";

Deno.test("email 整理：小寫去空白；路徑字元、空白、多個 @ 一律不合格", () => {
  assertEquals(cleanEmail("  Foo.Bar+x@Example.COM "), "foo.bar+x@example.com");
  for (const bad of ["", "a", "a@", "@b", "a@b@c", "a b@c", "a/b@c", "a\\b@c", "a:b@c", "../x@y", "a\n@b", 3, null, `${"x".repeat(120)}@y`]) {
    assertEquals(cleanEmail(bad), null, String(bad));
  }
});

Deno.test("parseReport：每筆只留四個欄位，權杖類的多餘欄位丟掉；任何一筆不合格整份退回", () => {
  const r = parseReport({ accounts: [{ vendor: "claude", email: "A@x.test", plan: "max", current: true, accessToken: "SECRET", org: "O" }, { vendor: "claude", email: "b@x.test" }] });
  assertEquals(r, [
    { vendor: "claude", email: "a@x.test", plan: "max", current: true },
    { vendor: "claude", email: "b@x.test", plan: "", current: false },
  ]);
  assert(!JSON.stringify(r).includes("SECRET"));
  assertEquals(parseReport({ accounts: [{ vendor: "grok", email: "G@x.test", plan: "", current: true, refresh_token: "SECRET" }] }), [{ vendor: "grok", email: "g@x.test", plan: "", current: true }]);
  assertEquals(parseReport({ accounts: [{ vendor: "codex", email: "C@x.test", plan: "plus", current: true, id_token: "SECRET" }] }), [{ vendor: "codex", email: "c@x.test", plan: "plus", current: true }]);
  assertEquals(parseReport({ accounts: [] }), []);
  // 名單本身不對才整份退回（#2510）
  for (const bad of [null, {}, { accounts: "x" }, { accounts: Array.from({ length: 21 }, () => ({ vendor: "claude", email: "a@x.test" })) }]) {
    assertEquals(parseReport(bad), null, JSON.stringify(bad));
  }
});

Deno.test("parseReport：muse 收進來、email 轉小寫、只留每週窗（#3381）", () => {
  const r = parseReport({ accounts: [{ vendor: "muse", email: "MUSE@NC47A65BC.ASN.LOCAL", plan: "free", current: true, windows: [
    { name: "weekly", left_pct: 95, resets_at: "2026-12-18T04:33:00Z", read_at: "2026-12-11T01:00:00Z" },
    { name: "five_hour", left_pct: 50, resets_at: "2026-12-11T06:00:00Z", read_at: "2026-12-11T01:00:00Z" },
  ] }] });
  assertEquals(r, [{ vendor: "muse", email: "muse@nc47a65bc.asn.local", plan: "free", current: true, windows: [
    { name: "weekly", left_pct: 95, resets_at: "2026-12-18T04:33:00.000Z", read_at: "2026-12-11T01:00:00.000Z" },
  ] }]);
  assertEquals(parseReport({ accounts: [{ vendor: "muse", email: "muse@nc47a65bc.asn.local", windows: [
    { name: "five_hour", left_pct: 50, resets_at: "2026-12-11T06:00:00Z", read_at: "2026-12-11T01:00:00Z" },
  ] }] }), [{ vendor: "muse", email: "muse@nc47a65bc.asn.local", plan: "", current: false }]);
});

Deno.test("parseReportEntries：壞的那一筆只丟那一筆，其餘照收；dropped 帶識別與原因代碼，最多 20 筆、每筆 80 字（#2510）", () => {
  const ok = { vendor: "claude", email: "ok@x.test", plan: "max", current: true };
  const cases: [unknown, string][] = [
    [{ vendor: "openai", email: "a@x.test" }, "bad_vendor"], [{ vendor: "claude", email: "bad" }, "bad_email"],
    [{ vendor: "claude", email: "a@x.test", plan: 5 }, "bad_plan"], [{ vendor: "claude", email: "a@x.test", plan: "x\n" }, "bad_plan"],
    [{ vendor: "claude", email: "a@x.test", current: "yes" }, "bad_flag"], [{ vendor: "claude", email: "a@x.test", login_failed: "yes" }, "bad_flag"],
    [{ vendor: "claude", email: "a@x.test", sub_state: "expired" }, "bad_sub_state"], [null, "not_object"], ["x", "not_object"], [[1], "not_object"],
  ];
  for (const [bad, reason] of cases) {
    const r = parseReportEntries({ accounts: [ok, bad, { ...ok, email: "two@x.test" }] });
    assertEquals(r?.accounts.map((a) => a.email), ["ok@x.test", "two@x.test"], JSON.stringify(bad));
    assertEquals(r?.dropped.map((d) => d.reason), [reason], JSON.stringify(bad));
    assertEquals(r?.dropped_total, 1);
  }
  // 識別：廠牌/email，清掉控制字元、截 80 字；不是物件回空字串
  const long = parseReportEntries({ accounts: [{ vendor: "claude", email: `a\nb${"x".repeat(100)}@y.test` }, 7] });
  assertEquals(long?.dropped.map((d) => [...d.id].length), [80, 0]);
  assert(!long?.dropped[0].id.includes("\n"));
  // 全好 → 沒有 dropped
  assertEquals(parseReportEntries({ accounts: [ok] })?.dropped, []);
  // 筆數上限：總共 20 筆都壞，dropped 最多留 20（名單上限 20，所以用總數檢查），dropped_total 照實
  const all = parseReportEntries({ accounts: Array.from({ length: 20 }, (_, i) => ({ vendor: "claude", email: `bad${i}` })) });
  assertEquals([all?.accounts.length, all?.dropped.length, all?.dropped_total], [0, 20, 20]);
});

Deno.test("parseReport：login_failed／login_incomplete 收布林、不帶當 false（不輸出）、型別不合整份退回", () => {
  const r = parseReport({ accounts: [{ vendor: "claude", email: "a@x.test", current: true, login_failed: true, login_incomplete: true }, { vendor: "claude", email: "b@x.test", login_failed: false }, { vendor: "claude", email: "c@x.test" }] });
  assertEquals(r, [
    { vendor: "claude", email: "a@x.test", plan: "", current: true, login_failed: true, login_incomplete: true },
    { vendor: "claude", email: "b@x.test", plan: "", current: false },
    { vendor: "claude", email: "c@x.test", plan: "", current: false },
  ]);
  for (const bad of ["yes", 1, "true", {}]) {
    assertEquals(parseReport({ accounts: [{ vendor: "claude", email: "a@x.test", login_failed: bad }] }), [], "壞的那一筆丟掉（#2510）");
    assertEquals(parseReport({ accounts: [{ vendor: "claude", email: "a@x.test", login_incomplete: bad }] }), []);
  }
});

Deno.test("acct_login_alert：收件人不由用戶端指定、只轉四個固定欄位；格式不合不呼叫資料庫；成功敲門鈴", async () => {
  const f = fakeDeps(() => ({ ok: true, bell_topics: ["bell-A", "bell-A", "bell-B"] }));
  const r = await handleAcctAction(f.deps, { id: "W" }, "acct_login_alert", { computer: "工作機", last_at: "2026-10-31T13:35:00Z", email: "A@x.test", timeouts: 3, to: "u:evil", to_node: "X", body: "Login expired SECRET", error_text: "SECRET", node: "Z" });
  assertEquals(r.status, 200);
  assertEquals(f.calls, [{ fn: "asn_relay_login_alert", args: { p_node: "W", p_computer: "工作機", p_last_at: "2026-10-31T13:35:00.000Z", p_email: "a@x.test", p_timeouts: 3 } }]);
  assertEquals(f.rings, ["bell-A", "bell-B"]);
  const g = fakeDeps();
  for (const bad of [{}, { computer: "x\ny", last_at: "2026-10-31T13:35:00Z" }, { computer: "x", last_at: "壞" }, { computer: "x", last_at: "2026-10-31T13:35:00Z", email: "bad" },
    { computer: "x", last_at: "2026-10-31T13:35:00Z", timeouts: -1 }, { computer: "x", last_at: "2026-10-31T13:35:00Z", timeouts: 1000 }, { computer: "x", last_at: "2026-10-31T13:35:00Z", timeouts: "3" }]) {
    assertEquals((await handleAcctAction(g.deps, { id: "W" }, "acct_login_alert", bad)).status, 400, JSON.stringify(bad));
  }
  assertEquals(g.calls.length, 0);
  const h = fakeDeps(() => ({ error: "rate_limited" }));
  assertEquals((await handleAcctAction(h.deps, { id: "W" }, "acct_login_alert", { computer: "x", last_at: "2026-10-31T13:35:00Z" })).status, 429);
  assertEquals(h.rings.length, 0);
});

Deno.test("parseSwitch：指令只帶節點與 email；多餘欄位（憑證、指令）丟掉", () => {
  assertEquals(parseSwitch({ node: "W", vendor: "claude", email: "B@X.test", token: "SECRET", command: "calc.exe" }), { node: "W", vendor: "claude", email: "b@x.test" });
  assertEquals(parseSwitch({ node: "W;x", vendor: "claude", email: "b@x.test" }), { error: "bad_request" });
  assertEquals(parseSwitch({ node: "W", vendor: "codex", email: "b@x.test" }), { node: "W", vendor: "codex", email: "b@x.test" });
  assertEquals(parseSwitch({ node: "W", vendor: "minimax", email: "B@X.test", token: "SECRET" }), { node: "W", vendor: "minimax", email: "b@x.test" });
  for (const vendor of ["gemini", "muse", "", null, ["claude"]]) assertEquals(parseSwitch({ node: "W", vendor, email: "b@x.test" }), { error: "bad_vendor" });
  assertEquals(parseSwitch({ node: "W", vendor: "grok", email: "B@X.test", token: "SECRET" }), { node: "W", vendor: "grok", email: "b@x.test" });
  assertEquals(parseSwitch({ node: "W", vendor: "claude", email: "../x" }), { error: "bad_email" });
  assertEquals(parseSwitch([1]), { error: "bad_request" });
});

Deno.test("acct_report：節點取自金鑰（body 指定的節點被忽略）", async () => {
  const { deps, calls } = fakeDeps(() => ({ ok: true, count: 1 }));
  const r = await handleAcctAction(deps, { id: "W" }, "acct_report", { node: "H", accounts: [{ vendor: "claude", email: "a@x.test", plan: "max", current: true }] });
  assertEquals(r, { status: 200, body: { ok: true, count: 1 } });
  // 第二筆是帳號列表（#374）：同樣只用金鑰所屬的節點
  const acc = [{ vendor: "claude", email: "a@x.test", plan: "max", current: true }];
  assertEquals(calls, [{ fn: "asn_relay_acct_report", args: { p_node: "W", p_accounts: acc } }, { fn: "asn_relay_acct_roster_report", args: { p_node: "W", p_accounts: acc, p_complete: true } }]);
  const bad = fakeDeps();
  assertEquals((await handleAcctAction(bad.deps, { id: "W" }, "acct_report", { accounts: "x" })).status, 400);
  assertEquals(bad.calls, [], "名單格式不對不碰資料庫");
});

Deno.test("acct_switch：actor 由金鑰決定；通過就敲對方門鈴、回指令編號", async () => {
  const { deps, calls, rings } = fakeDeps();
  const r = await handleAcctAction(deps, { id: "H" }, "acct_switch", { node: "W", vendor: "claude", email: "B@x.test", requested_by: "偽造" });
  assertEquals(r, { status: 200, body: { id: ID } });
  assertEquals(calls.filter((c) => c.fn !== "asn_relay_auth_observe"), [{ fn: "asn_relay_acct_switch", args: { p_actor: "H", p_node: "W", p_vendor: "claude", p_email: "b@x.test" } }]); // 通過方式記錄另有 auth_observe_test.ts
  assertEquals(rings, ["bell-W"]);
});

Deno.test("acct_switch：資料庫拒絕時對應狀態碼與中文原因，不敲門鈴；非擁有者一律 403", async () => {
  for (const [code, status] of [["forbidden", 403], ["not_found", 404], ["asn_offline", 409], ["unknown_account", 409], ["busy", 409], ["rate_limited", 429], ["bad_email", 400]] as const) {
    const { deps, rings } = fakeDeps(() => ({ error: code }));
    const r = await handleAcctAction(deps, { id: "G" }, "acct_switch", { node: "W", vendor: "claude", email: "b@x.test" });
    assertEquals([r.status, r.body.error], [status, code]);
    assert(typeof r.body.detail === "string" && r.body.detail.length > 0);
    assertEquals(rings, []);
  }
  const { deps, calls } = fakeDeps();
  assertEquals((await handleAcctAction(deps, { id: "H" }, "acct_switch", { node: "W", vendor: "claude", email: "nope" })).status, 400);
  assertEquals(calls, []);
});

Deno.test("acct_list／acct_switch_status／pending／result 的參數檢查與轉送", async () => {
  const a = fakeDeps(() => ({ node: "W", accounts: [], reported_at: null, asn_online: false }));
  assertEquals((await handleAcctAction(a.deps, { id: "H" }, "acct_list", { node: "W" })).status, 200);
  assertEquals(a.calls[0], { fn: "asn_relay_acct_list", args: { p_actor: "H", p_node: "W" } });
  assertEquals((await handleAcctAction(a.deps, { id: "H" }, "acct_list", { node: "W W" })).status, 400);

  const s = fakeDeps(() => ({ switches: [] }));
  assertEquals((await handleAcctAction(s.deps, { id: "H" }, "acct_switch_status", { ids: ID })).status, 200);
  assertEquals(s.calls[0].args, { p_actor: "H", p_ids: [ID] });
  assertEquals((await handleAcctAction(s.deps, { id: "H" }, "acct_switch_status", { ids: ["x"] })).status, 400);
  assertEquals((await handleAcctAction(s.deps, { id: "H" }, "acct_switch_status", { ids: [] })).status, 400);

  const p = fakeDeps(() => ({ requests: [{ id: ID, requested_by: "H", vendor: "claude", email: "b@x.test" }] }));
  const pr = await handleAcctAction(p.deps, { id: "W" }, "acct_switch_pending", {});
  assertEquals(pr.body.requests.length, 1);
  assertEquals(p.calls[0], { fn: "asn_relay_acct_switch_pending", args: { p_node: "W" } });
  await handleAcctAction(p.deps, { id: "W" }, "acct_switch_pending", { again: true });
  assertEquals(p.calls[1].args, { p_node: "W", p_again: true });
  await handleAcctAction(p.deps, { id: "W" }, "acct_switch_pending", { again: "1" });
  assertEquals(p.calls[2].args, { p_node: "W" });

  const res = fakeDeps(() => ({ ok: true }));
  assertEquals((await handleAcctAction(res.deps, { id: "W" }, "acct_switch_result", { id: ID, status: "ok", detail: "x".repeat(900) })).status, 200);
  assertEquals((res.calls[0].args.p_detail as string).length, 300);
  for (const bad of [{ id: "x", status: "ok" }, { id: ID, status: "pending" }, { id: ID, status: "taken" }, {}]) {
    assertEquals((await handleAcctAction(res.deps, { id: "W" }, "acct_switch_result", bad)).status, 400);
  }
});

// relay/index.ts 是 Deno.serve 入口、無法直接 import：守「帳號動作在金鑰驗證之後、行動者只取自金鑰（me）」
Deno.test("relay/index.ts：帳號動作排在金鑰驗證之後，行動者是 me（不接受 body 指定）", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const auth = src.indexOf("asn_relay_auth");
  const at = src.indexOf("ACCT_ACTIONS.has(action)");
  assert(auth > 0 && at > auth, "帳號動作要在金鑰驗證之後");
  const block = src.slice(at, at + 1200);
  assert(block.includes("handleAcctAction(") && block.includes(", me, action"));
  // 資料庫函式：擁有者判定與 launch 同一套，且所有函式只給 service_role
  const sql = Deno.readTextFileSync(new URL("../../migrations/20261021040000_asn_account_switch.sql", import.meta.url));
  assertEquals((sql.match(/role = 'owner' and status = 'active'/g) ?? []).length, 2, "acct_list 與 acct_switch 都要驗擁有者");
  assertEquals((sql.match(/grant execute on function/g) ?? []).length, (sql.match(/revoke all on function/g) ?? []).length);
  assert(!/grant execute on function[^;]*\bto (anon|authenticated|public)\b/.test(sql));
});

Deno.test("動作清單與分派一致", () => {
  assertEquals([...ACCT_ACTIONS].sort(), ["acct_list", "acct_login_alert", "acct_report", "acct_roster", "acct_switch", "acct_switch_cancel", "acct_switch_pending", "acct_switch_result", "acct_switch_status"]);
});

Deno.test("acct_switch_cancel：只帶指令編號、行動者取自金鑰；那台已收到回 409 taken、結束的回 409 done、別人的回 404；格式不對不打資料庫", async () => {
  const ok = fakeDeps(() => ({ ok: true }));
  const r = await handleAcctAction(ok.deps, { id: "P" }, "acct_switch_cancel", { id: ID, actor: "H", node: "W" });
  assertEquals(r, { status: 200, body: { ok: true } });
  assertEquals(ok.calls, [{ fn: "asn_relay_acct_switch_cancel", args: { p_actor: "P", p_id: ID } }]);
  for (const [code, status] of [["taken", 409], ["done", 409], ["not_found", 404]] as const) {
    const d = fakeDeps(() => ({ error: code }));
    const res = await handleAcctAction(d.deps, { id: "P" }, "acct_switch_cancel", { id: ID });
    assertEquals(res.status, status, code);
    assertEquals(res.body.error, code);
    assert(typeof res.body.detail === "string" && res.body.detail !== "操作失敗", code);
  }
  const bad = fakeDeps(() => ({ ok: true }));
  for (const p of [{}, { id: "x" }, { id: 7 }, { ids: [ID] }, null]) {
    assertEquals((await handleAcctAction(bad.deps, { id: "P" }, "acct_switch_cancel", p)).status, 400);
  }
  assertEquals(bad.calls, []);
});

Deno.test("上次確認可用（#1512 C2）：只收 claude、UTC 到秒的 ISO、合理範圍；不合格只丟這一欄，不退回整份", () => {
  const NOW = Date.UTC(2026, 10, 15, 9, 0, 0);
  assertEquals(parseUsableAt("2026-11-15T08:05:00Z", NOW), "2026-11-15T08:05:00Z");
  assertEquals(parseUsableAt("2026-11-15T09:09:59Z", NOW), "2026-11-15T09:09:59Z", "電腦時鐘快一點（10 分鐘內）照收");
  for (const bad of [1763194000000, true, null, undefined, {}, "", "2026-11-15", "2026-11-15T08:05:00", "2026-11-15T08:05:00.123Z", "2026-11-15T08:05:00+08:00",
    "2026-02-30T08:00:00Z", "2019-12-31T23:59:59Z", "2026-11-15T09:10:01Z", "2026-11-15T08:05:00Z ", "abc"]) {
    assertEquals(parseUsableAt(bad, NOW), null, JSON.stringify(bad));
  }
  const ok = "2020-01-02T03:04:05Z";
  const r = parseReport({ accounts: [
    { vendor: "claude", email: "a@x.test", current: true, usable_at: ok },
    { vendor: "claude", email: "b@x.test", usable_at: "壞掉的時間" },
    { vendor: "codex", email: "c@x.test", usable_at: ok },
  ] });
  assertEquals(r, [
    { vendor: "claude", email: "a@x.test", plan: "", current: true, usable_at: ok },
    { vendor: "claude", email: "b@x.test", plan: "", current: false },
    { vendor: "codex", email: "c@x.test", plan: "", current: false },
  ], "壞的只丟這一欄、整份照收；別家不帶");
});


Deno.test("parseReport：sub_state 只收 active／lapsed／unknown、不帶或 null 不輸出、其他整份退回（#1646）", () => {
  const r = parseReport({ accounts: [
    { vendor: "claude", email: "a@x.test", sub_state: "lapsed" }, { vendor: "claude", email: "b@x.test", sub_state: "active" },
    { vendor: "claude", email: "c@x.test", sub_state: "unknown" }, { vendor: "claude", email: "d@x.test" }, { vendor: "claude", email: "e@x.test", sub_state: null }] });
  assertEquals(r, [
    { vendor: "claude", email: "a@x.test", plan: "", current: false, sub_state: "lapsed" },
    { vendor: "claude", email: "b@x.test", plan: "", current: false, sub_state: "active" },
    { vendor: "claude", email: "c@x.test", plan: "", current: false, sub_state: "unknown" },
    { vendor: "claude", email: "d@x.test", plan: "", current: false },
    { vendor: "claude", email: "e@x.test", plan: "", current: false },
  ]);
  for (const bad of [true, 1, "Lapsed", "expired", "", {}, ["lapsed"]]) {
    assertEquals(parseReport({ accounts: [{ vendor: "claude", email: "a@x.test", sub_state: bad }] }), [], JSON.stringify(bad));
  }
});

Deno.test("acct_report：sub_state 會原樣交給兩支寫入函式（白名單放行）；型別不對不碰資料庫", async () => {
  const { deps, calls } = fakeDeps(() => ({ ok: true, count: 1 }));
  const acc = [{ vendor: "claude", email: "a@x.test", plan: "", current: true, sub_state: "lapsed" }];
  const r = await handleAcctAction(deps, { id: "W" }, "acct_report", { accounts: acc });
  assertEquals(r.status, 200);
  assertEquals(calls, [{ fn: "asn_relay_acct_report", args: { p_node: "W", p_accounts: acc } }, { fn: "asn_relay_acct_roster_report", args: { p_node: "W", p_accounts: acc, p_complete: true } }]);
  // #2510：型別不對的那一筆丟掉；名單非空但全丟光＝不碰資料庫（不然會把這台已存的清單清空）、回成功並列出被丟的
  const bad = fakeDeps();
  const br = await handleAcctAction(bad.deps, { id: "W" }, "acct_report", { accounts: [{ vendor: "claude", email: "a@x.test", sub_state: "expired" }] });
  assertEquals(br, { status: 200, body: { ok: true, count: 0, dropped: ["claude/a@x.test"], dropped_reasons: ["bad_sub_state"] } });
  assertEquals(bad.calls, []);
});

Deno.test("acct_report（#2510）：一筆壞＋兩筆好 → 兩筆照寫、回成功並帶 dropped；全好 → 回應與以前逐字相同；名單不是陣列／超過 20 筆才 400", async () => {
  const good = [{ vendor: "claude", email: "a@x.test", plan: "max", current: true }, { vendor: "codex", email: "c@x.test", plan: "", current: false }];
  const mixed = fakeDeps(() => ({ ok: true, count: 2 }));
  const r = await handleAcctAction(mixed.deps, { id: "W" }, "acct_report", { accounts: [good[0], { vendor: "claude", email: "壞掉" }, good[1]] });
  assertEquals(r, { status: 200, body: { ok: true, count: 2, dropped: ["claude/壞掉"], dropped_reasons: ["bad_email"] } });
  assertEquals(mixed.calls.map((c) => c.args.p_accounts), [good, good], "兩支寫入函式都只收到好的");
  const clean = fakeDeps(() => ({ ok: true, count: 2 }));
  assertEquals((await handleAcctAction(clean.deps, { id: "W" }, "acct_report", { accounts: good })).body, { ok: true, count: 2 });
  // 資料庫（新版）又丟掉的也併進 dropped；舊版資料庫沒有這兩個鍵＝沒影響
  const db = fakeDeps((c) => (c.fn === "asn_relay_acct_report" ? { ok: true, count: 1, dropped: ["claude/x@y"], dropped_reasons: ["bad_plan"] } : { ok: true, skipped: [] }));
  assertEquals((await handleAcctAction(db.deps, { id: "W" }, "acct_report", { accounts: good })).body, { ok: true, count: 1, dropped: ["claude/x@y"], dropped_reasons: ["bad_plan"] });
  const none = fakeDeps();
  for (const b of [null, {}, { accounts: "x" }, { accounts: Array.from({ length: 21 }, () => good[0]) }]) {
    assertEquals((await handleAcctAction(none.deps, { id: "W" }, "acct_report", b)).status, 400, JSON.stringify(b));
  }
  assertEquals(none.calls, []);
  // 空名單 [] 照舊視為「這台現在沒有帳號」，照舊寫入
  const empty = fakeDeps(() => ({ ok: true, count: 0 }));
  assertEquals((await handleAcctAction(empty.deps, { id: "W" }, "acct_report", { accounts: [] })).body, { ok: true, count: 0 });
  assertEquals(empty.calls.length, 2);
});

Deno.test("acct_report（#2510 二審）：舊廠牌送來有東西卻全壞＋好的 gemini → 跳過舊寫入（asn_accounts 不動）、帳號列表只寫 gemini、回應帶 dropped", async () => {
  const gem = { vendor: "gemini", email: "g@x.test", plan: "", current: false };
  const bad = fakeDeps(() => ({ ok: true, count: 1 }));
  const r = await handleAcctAction(bad.deps, { id: "W" }, "acct_report", { accounts: [{ vendor: "claude", email: "壞掉" }, gem] });
  assertEquals(r, { status: 200, body: { ok: true, count: 1, dropped: ["claude/壞掉"], dropped_reasons: ["bad_email"] } });
  assertEquals(bad.calls.map((c) => c.fn), ["asn_relay_acct_roster_report"], "不呼叫 asn_relay_acct_report");
  assertEquals(bad.calls[0].args.p_accounts, [gem]);
});

Deno.test("acct_report（#2510 二審）：舊廠牌本來就沒送（這台真的沒有）＋好的 gemini → 照舊呼叫、照舊寫空", async () => {
  const gem = { vendor: "gemini", email: "g@x.test", plan: "", current: false };
  const t = fakeDeps(() => ({ ok: true, count: 0 }));
  await handleAcctAction(t.deps, { id: "W" }, "acct_report", { accounts: [gem] });
  assertEquals(t.calls.map((c) => c.fn), ["asn_relay_acct_report", "asn_relay_acct_roster_report"]);
  assertEquals(t.calls[0].args.p_accounts, []);
});

Deno.test("acct_report（#2510 二審）：存著 A、B，新回報 A 好 B 壞 → 兩支寫入都只收 A（有意：清單是這次收下的整份覆寫，B 這一輪消失，下一份好的回報就回來）", async () => {
  const a = { vendor: "claude", email: "a@x.test", plan: "max", current: true };
  const t = fakeDeps(() => ({ ok: true, count: 1 }));
  await handleAcctAction(t.deps, { id: "W" }, "acct_report", { accounts: [a, { vendor: "claude", email: "B壞掉" }] });
  assertEquals(t.calls.map((c) => [c.fn, c.args.p_accounts]), [["asn_relay_acct_report", [a]], ["asn_relay_acct_roster_report", [a]]]);
});

Deno.test("acct_roster：後台回的 sub_state 原樣傳給用戶端", async () => {
  const data = { now: "2026-11-22T00:00:00Z", accounts: [{ vendor: "claude", account: "a@x.test", nodes: [{ node: "W", sub_state: "lapsed" }] }] };
  const { deps } = fakeDeps(() => data);
  const r = await handleAcctAction(deps, { id: "W" }, "acct_roster", {}, "11111111-1111-1111-1111-111111111111");
  assertEquals(r, { status: 200, body: data });
});

Deno.test("acct_report 訂閱失效通知：資料庫回 mail_ids 才推播、敲門鈴；沒有（舊函式）不推；推播丟例外不影響回報結果", async () => {
  const MAIL = "22222222-2222-2222-2222-222222222222";
  const body = { accounts: [{ vendor: "claude", email: "a@x.test", plan: "max", current: true, sub_state: "lapsed" }] };
  const run = async (answer: unknown, onSubLapsed?: (id: string) => void) => {
    const f = fakeDeps((c) => (c.fn === "asn_relay_acct_report" ? answer : { ok: true }));
    const r = await handleAcctAction({ ...f.deps, onSubLapsed }, { id: "W" }, "acct_report", body);
    return { r, ...f };
  };
  const pushed: string[] = [];
  const a = await run({ ok: true, count: 1, mail_ids: [MAIL, "不是編號", 5], bell_topics: ["bell-W", "bell-W"] }, (id) => pushed.push(id));
  assertEquals(a.r, { status: 200, body: { ok: true, count: 1 } });
  assertEquals(pushed, [MAIL], "只推合格的信件編號");
  assertEquals(a.rings, ["bell-W"], "門鈴去重");
  const pushed2: string[] = [];
  const b = await run({ ok: true, count: 1 }, (id) => pushed2.push(id));
  assertEquals(b.r.status, 200);
  assertEquals(pushed2, [], "舊資料庫函式沒有 mail_ids：不推");
  const c = await run({ ok: true, count: 1, mail_ids: [MAIL] }, () => { throw new Error("push down"); });
  assertEquals(c.r, { status: 200, body: { ok: true, count: 1 } }, "推播出錯不影響回報");
  const d = await run({ ok: true, count: 1, mail_ids: [MAIL] });
  assertEquals(d.r.status, 200, "沒給 onSubLapsed 也不壞");
});

Deno.test("#1881 acct_login_alert：新版 ASN 不帶電腦名稱也收（設備名由資料庫讀後台記的名字）", async () => {
  const f = fakeDeps(() => ({ ok: true, bell_topics: [] }));
  const r = await handleAcctAction(f.deps, { id: "W" }, "acct_login_alert", { last_at: "2026-10-31T13:35:00Z", email: "a@x.test", timeouts: 0 });
  assertEquals(r.status, 200);
  assertEquals(f.calls, [{ fn: "asn_relay_login_alert", args: { p_node: "W", p_computer: "", p_last_at: "2026-10-31T13:35:00.000Z", p_email: "a@x.test", p_timeouts: 0 } }]);
});
