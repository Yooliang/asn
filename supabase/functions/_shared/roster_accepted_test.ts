import { assert, assertEquals } from "jsr:@std/assert@1";
import { acceptedRosterAgents, planRosterGroupSync, ROSTER_CWD_LABEL_MAX, ROSTER_NAME_MAX, ROSTER_STATUS_MAX, rosterAllDropped, rosterEntryAccepted, normalizeRosterAgents } from "./roster.ts";
import { type RoomDeps, syncNodeAuto } from "./rooms.ts";

// #2498：資料庫丟掉不合規條目後，Edge 的群組同步（改名、自動入群／離開）怎麼做
const A = { name: "甲" }, B = { name: "乙" }, C = { name: "丙" };
const LONG = "x".repeat(ROSTER_NAME_MAX + 1);
const sql = Deno.readTextFileSync(new URL("../../migrations/20261128100000_roster_drop_bad_entry.sql", import.meta.url));
const index = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url));

Deno.test("守門：TS 逐筆規則的上限數字與判斷方式，跟 migration 原文一致（任一邊改了另一邊沒改就紅）", () => {
  const num = (re: RegExp) => { const m = sql.match(re); assert(m, String(re)); return Number(m![1]); };
  assertEquals(num(/char_length\(a\.v->>'name'\) > (\d+) then 'too_long'/), ROSTER_NAME_MAX);
  assertEquals(num(/char_length\(coalesce\(a\.v->>'status', ''\)\) > (\d+) then 'status_too_long'/), ROSTER_STATUS_MAX);
  assertEquals(num(/char_length\(coalesce\(a\.v->>'cwd_label', ''\)\) > (\d+) then 'cwd_label_too_long'/), ROSTER_CWD_LABEL_MAX);
  // 判斷方式：是物件、name 要是字串、長度至少 1、不 trim（SQL 沒有 btrim／trim）
  for (const s of ["jsonb_typeof(a.v) <> 'object'", "jsonb_typeof(a.v->'name') is distinct from 'string'", "char_length(a.v->>'name') = 0"]) assert(sql.includes(s), s);
  const rules = sql.slice(sql.indexOf("case when jsonb_typeof(a.v) <> 'object'"), sql.indexOf("end as reason"));
  assert(!/trim/i.test(rules), "逐筆規則不 trim");
  // 名單上限 100 筆照舊整份拒絕（Edge 不處理）
  assert(sql.includes("jsonb_array_length(p_agents) > 100"));
});

Deno.test("rosterEntryAccepted：四項逐筆規則（含邊界）", () => {
  assertEquals(rosterEntryAccepted(null), false);
  assertEquals(rosterEntryAccepted("甲"), false);
  assertEquals(rosterEntryAccepted([]), false);
  assertEquals(rosterEntryAccepted({}), false);
  assertEquals(rosterEntryAccepted({ name: 5 }), false);
  assertEquals(rosterEntryAccepted({ name: "" }), false);
  assertEquals(rosterEntryAccepted({ name: " " }), true, "不 trim：只有空白算 1 字");
  assertEquals(rosterEntryAccepted({ name: "字".repeat(60) }), true);
  assertEquals(rosterEntryAccepted({ name: "字".repeat(61) }), false);
  assertEquals(rosterEntryAccepted({ name: "😀".repeat(60) }), true, "以字元數算，不是 UTF-16 長度");
  assertEquals(rosterEntryAccepted({ name: "a", status: "s".repeat(20) }), true);
  assertEquals(rosterEntryAccepted({ name: "a", status: "s".repeat(21) }), false);
  assertEquals(rosterEntryAccepted({ name: "a", status: null }), true);
  assertEquals(rosterEntryAccepted({ name: "a", cwd_label: "c".repeat(80) }), true);
  assertEquals(rosterEntryAccepted({ name: "a", cwd_label: "c".repeat(81) }), false);
});

Deno.test("acceptedRosterAgents：全收下、部分丟、全部丟、空陣列", () => {
  assertEquals(acceptedRosterAgents([A, B, C]), [A, B, C]);
  assertEquals(acceptedRosterAgents([A, { name: LONG }, C]), [A, C]);
  assertEquals(acceptedRosterAgents([{ name: LONG }, { name: "" }]), []);
  assertEquals(acceptedRosterAgents([]), []);
});

Deno.test("丟掉超過 20 筆（資料庫的 dropped 只回 20 筆）：25 筆不合規＋2 筆合規，改名與自動入群只用那 2 筆", () => {
  const bad = Array.from({ length: 25 }, (_, i) => ({ name: LONG + i, renamed_from: "OLD" + i }));
  const good = [{ name: "好1", renamed_from: "舊1" }, { name: "好2" }];
  const raw = [...bad, ...good];
  const dropped = Array.from({ length: 20 }, (_, i) => LONG.slice(0, 80) + i); // 資料庫只回 20 筆
  const plan = planRosterGroupSync(raw, raw, dropped, 2, "H");
  assertEquals(plan.renames, [{ from: "舊1", to: "好1" }]);
  assertEquals(plan.windows, ["好1", "好2"]);
  assertEquals(plan.skip, false);
  assertEquals(plan.skipLeave, true);
});

Deno.test("rosterAllDropped：只有「上傳不空、有丟、count 0」才算全部不合規", () => {
  assertEquals(rosterAllDropped(2, ["a", "b"], 0), true);
  assertEquals(rosterAllDropped(0, [], 0), false);
  assertEquals(rosterAllDropped(2, ["a"], 1), false);
  assertEquals(rosterAllDropped(2, [], 2), false);
});

// 假的收發室依賴：只記有沒有呼叫套用（離開與已讀位置都由 asn_relay_room_auto_apply 在資料庫端動）
function fake() {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: RoomDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: fn === "asn_relay_room_auto_rules" ? [{ room: "g", prefixes: [""].concat(["A", "B", "N"]) }] : {}, error: null });
    },
    ring: () => Promise.resolve(),
    rosterHas: () => Promise.resolve(true),
  };
  return { deps, calls };
}
const applied = (calls: { fn: string }[]) => calls.some((c) => c.fn === "asn_relay_room_auto_apply");
const applyArgs = (calls: { fn: string; args: Record<string, unknown> }[]) => calls.find((c) => c.fn === "asn_relay_room_auto_apply")?.args;

async function runGroupSync(raw: Array<Record<string, unknown>>, dropped: string[], count: number) {
  const agents = normalizeRosterAgents(raw, "H");
  const plan = planRosterGroupSync(raw, agents, dropped, count, "H");
  const { deps, calls } = fake();
  if (!plan.skip) await syncNodeAuto(deps, "H", plan.windows, { skipLeave: plan.skipLeave });
  return { plan, calls };
}

Deno.test("全部不合規：A、B 仍是成員、已讀位置不變（沒有改名、沒有呼叫自動套用）", async () => {
  const raw = [{ name: "A" + LONG, renamed_from: "A" }, { name: "" , renamed_from: "B" }];
  const { plan, calls } = await runGroupSync(raw, ["A" + LONG.slice(0, 79), ""], 0);
  assertEquals(plan.skip, true);
  assertEquals(plan.renames, []);
  assertEquals(calls.length, 0);
});

// #2501：部分不合規那一輪照常呼叫自動套用（合規的新視窗要入群），但帶 p_skip_leave: true（資料庫端不做離開、不動已讀位置）
Deno.test("部分不合規：A 合規、B 不合規，自動套用照常呼叫但帶 p_skip_leave: true（A、B 都不會被標離開）", async () => {
  const { plan, calls } = await runGroupSync([{ name: "A" }, { name: LONG.replace("x", "B") }], ["B"], 1);
  assertEquals(plan.skip, false);
  assertEquals(plan.windows, ["A"]);
  assertEquals(plan.skipLeave, true);
  assertEquals(applied(calls), true);
  assertEquals(applyArgs(calls), { p_node: "H", p_joins: [{ room: "g", name: "A" }], p_skip_leave: true });
});

Deno.test("夥伴改名後新名太長被丟：舊名 OLD 仍是成員、已讀位置不變、沒有改名（有帶或沒帶 renamed_from）", async () => {
  for (const withFrom of [true, false]) {
    const tooLong = { name: "N".repeat(61), ...(withFrom ? { renamed_from: "OLD" } : {}) };
    const { plan, calls } = await runGroupSync([{ name: "A" }, tooLong], ["N".repeat(61)], 1);
    assertEquals(plan.renames, [], "新名被丟掉的那筆不拿去改名");
    assertEquals(plan.windows, ["A"]);
    assertEquals(applyArgs(calls)?.p_skip_leave, true, "帶 p_skip_leave＝沒有離開，OLD 仍在群組");
  }
  // 新名被收下的改名照做
  const { plan } = await runGroupSync([{ name: "N", renamed_from: "OLD" }, { name: LONG }], [LONG.slice(0, 80)], 1);
  assertEquals(plan.renames, [{ from: "OLD", to: "N" }]);
});

Deno.test("沒丟任何一筆、或上傳空陣列：行為與改之前逐字相同（全部名字、離開照常）", async () => {
  const raw = [{ name: "A", renamed_from: "OLD" }, { name: "B" }];
  const { plan, calls } = await runGroupSync(raw, [], 2);
  assertEquals(plan, { skip: false, renames: [{ from: "OLD", to: "A" }], windows: ["A", "B"], skipLeave: false });
  assertEquals(applied(calls), true);
  const empty = await runGroupSync([], [], 0);
  assertEquals(empty.plan.skip, false);
  assertEquals(empty.plan.skipLeave, false);
  assertEquals(applied(empty.calls), true, "真的清空名單，離開照常");
});

Deno.test("syncNodeAuto：skipLeave 沒帶時參數與以前一樣（沒有 p_skip_leave）；帶了照常呼叫、多帶 p_skip_leave: true", async () => {
  const a = fake();
  await syncNodeAuto(a.deps, "H", ["A"]);
  assertEquals(a.calls.map((c) => c.fn), ["asn_relay_room_auto_rules", "asn_relay_room_auto_apply"]);
  assertEquals(applyArgs(a.calls), { p_node: "H", p_joins: [{ room: "g", name: "A" }] });
  const b = fake();
  await syncNodeAuto(b.deps, "H", ["A"], { skipLeave: false });
  assertEquals(b.calls.map((c) => c.fn), ["asn_relay_room_auto_rules", "asn_relay_room_auto_apply"]);
  assertEquals(applyArgs(b.calls), { p_node: "H", p_joins: [{ room: "g", name: "A" }] });
  const c = fake();
  await syncNodeAuto(c.deps, "H", ["A"], { skipLeave: true });
  assertEquals(c.calls.map((x) => x.fn), ["asn_relay_room_auto_rules", "asn_relay_room_auto_apply"]);
  assertEquals(applyArgs(c.calls), { p_node: "H", p_joins: [{ room: "g", name: "A" }], p_skip_leave: true });
});

Deno.test("relay/index.ts：群組同步全交給 planRosterGroupSync，skip 時整段不做，skipLeave 傳給 syncNodeAuto", () => {
  const start = index.indexOf("const dropped = rosterDropped(data)");
  const blk = index.slice(start, index.indexOf("dropped.length ? { ok: true, count: data.count, dropped }"));
  const plan = blk.indexOf("planRosterGroupSync(b.agents, agents, dropped, data.count, me.id)");
  const guard = blk.indexOf("if (!plan.skip)");
  assert(plan > 0 && guard > plan);
  assert(blk.indexOf("plan.renames") > guard && blk.indexOf("syncNodeAuto(roomDeps(), me.id, plan.windows, { skipLeave: plan.skipLeave })") > guard);
  assert(!blk.includes("renamesFromRoster(b.agents") && !/syncNodeAuto\(roomDeps\(\), me\.id, agents\.map/.test(blk));
});

Deno.test("relay/index.ts：有丟條目時留一行 log（節點、筆數、原因代碼），不帶名字原文", () => {
  const start = index.indexOf("const dropped = rosterDropped(data)");
  const blk = index.slice(start, index.indexOf("dropped.length ? { ok: true, count: data.count, dropped }"));
  const line = blk.split("\n").find((l) => l.includes('console.warn("roster_dropped"'));
  assert(line, "要有 roster_dropped 這行 log");
  // 這行 log 在 dropped.length 的條件裡（同一行 if，且在 plan 算好之後）
  assert(/^\s*if \(dropped\.length > 0\) console\.warn\(/.test(line!), "log 要受 dropped.length 條件控制");
  assert(blk.indexOf(line!) > blk.indexOf("const plan = planRosterGroupSync("));
  // 引數只有節點代號、筆數與原因代碼
  const args = line!.slice(line!.indexOf("console.warn("));
  assert(args.includes("me.id") && args.includes("dropped.length") && args.includes('"all_dropped"') && args.includes('"partial_dropped"'));
  // 引數不直接帶 dropped 陣列（會把名字原文寫進 log）
  assert(!/dropped[),\]]/.test(args), "log 引數不能直接帶 dropped 陣列");
  assert(!/\b(agents|b\.agents|name)\b/.test(args), "log 引數不能帶視窗名單或名字");
});
