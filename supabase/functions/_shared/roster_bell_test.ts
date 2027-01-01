import { assert, assertEquals } from "jsr:@std/assert@1";
import { askRosterRing, flushRosterBellLater, ringRosterOf, ROSTER_BELL_DUE_MAX_MS, ROSTER_BELL_MARGIN_MS, rosterBellDueMs, scheduleRosterBellFlush } from "./roster_bell.ts";

const index = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url)).replace(/\r\n/g, "\n");
const sql = Deno.readTextFileSync(new URL("../../migrations/20261219120000_roster_bell_merge.sql", import.meta.url)).replace(/\r\n/g, "\n");

function fake(replies: Array<{ data: unknown; error?: unknown }>) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rung: string[] = [];
  const slept: number[] = [];
  return {
    calls, rung, slept,
    deps: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        calls.push([fn, args]);
        const r = replies.shift() ?? { data: {} };
        return Promise.resolve({ data: r.data, error: r.error ?? null });
      },
      ring: (t: string) => { rung.push(t); return Promise.resolve(); },
      sleep: (ms: number) => { slept.push(ms); return Promise.resolve(); },
    },
  };
}

Deno.test("名單鈴待送秒數：只收 1～60000 的整數毫秒，其他（舊資料庫沒這個鍵、壞值）一律不排補敲", () => {
  assertEquals(rosterBellDueMs({ bell_due_ms: 1 }), 1);
  assertEquals(rosterBellDueMs({ bell_due_ms: 29500 }), 29500);
  assertEquals(rosterBellDueMs({ bell_due_ms: 60000 }), 60000);
  for (const v of [0, -5, 60001, 1.5, "300", null, undefined, NaN, Infinity]) assertEquals(rosterBellDueMs({ bell_due_ms: v }), null);
  assertEquals(rosterBellDueMs({ count: 3, bell_topics: [] }), null);
  assertEquals(rosterBellDueMs(null), null);
});

Deno.test("到點補敲：等到點再多一點點，問資料庫要門鈴，有幾個敲幾個", async () => {
  const f = fake([{ data: { bell_topics: ["a", "b", "a"] } }]);
  await flushRosterBellLater(f.deps, "n1", 1200);
  assertEquals(f.slept, [1200 + ROSTER_BELL_MARGIN_MS]);
  assertEquals(f.calls, [["asn_relay_roster_bell_flush", { p_node: "n1" }]]);
  assertEquals(f.rung, ["a", "b"]);
});

Deno.test("到點補敲：資料庫說還沒到點就再等一次，最多問兩次", async () => {
  const f = fake([{ data: { bell_topics: [], bell_due_ms: 800 } }, { data: { bell_topics: ["x"] } }]);
  await flushRosterBellLater(f.deps, "n1", 100);
  assertEquals(f.slept, [100 + ROSTER_BELL_MARGIN_MS, 800 + ROSTER_BELL_MARGIN_MS]);
  assertEquals(f.rung, ["x"]);
  const g = fake([{ data: { bell_due_ms: 5 } }, { data: { bell_due_ms: 5 } }, { data: { bell_topics: ["y"] } }]);
  await flushRosterBellLater(g.deps, "n1", 5);
  assertEquals(g.calls.length, 2);
  assertEquals(g.rung, []);
});

Deno.test("到點補敲：別台已經補敲過（資料庫回空）就不敲；資料庫出錯不敲、寫進 log", async () => {
  const f = fake([{ data: { bell_topics: [] } }]);
  await flushRosterBellLater(f.deps, "n1", 10);
  assertEquals(f.rung, []);
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    const g = fake([{ data: null, error: { message: "boom" } }]);
    await flushRosterBellLater(g.deps, "n1", 10);
    assertEquals(g.rung, []);
  } finally {
    console.error = orig;
  }
  assertEquals(logged.length, 1);
  assertEquals(logged[0][0], "roster bell flush failed");
});

Deno.test("到點補敲：資料庫拒絕（設備在等待中被停用）不敲、寫進 log", async () => {
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    const f = fake([{ data: { error: "forbidden" } }]);
    await flushRosterBellLater(f.deps, "n1", 10);
    assertEquals(f.rung, []);
  } finally {
    console.error = orig;
  }
  assertEquals(logged.map((l) => l[0]), ["roster bell flush refused"]);
});

Deno.test("排補敲：名單回應帶待送秒數才在背景排，照傳這台與秒數；沒帶就不排", async () => {
  const f = fake([{ data: { bell_topics: ["z"] } }]);
  const jobs: Promise<unknown>[] = [];
  const deps = { ...f.deps, background: (p: Promise<unknown>) => { jobs.push(p); } };
  assertEquals(scheduleRosterBellFlush(deps, "n1", { count: 1, bell_topics: [] }), false);
  assertEquals(scheduleRosterBellFlush(deps, "n1", null), false);
  assertEquals(jobs.length, 0);
  assertEquals(scheduleRosterBellFlush(deps, "n7", { count: 1, bell_topics: [], bell_due_ms: 2500 }), true);
  assertEquals(jobs.length, 1);
  await jobs[0];
  assertEquals(f.slept, [2500 + ROSTER_BELL_MARGIN_MS]);
  assertEquals(f.calls, [["asn_relay_roster_bell_flush", { p_node: "n7" }]]);
  assertEquals(f.rung, ["z"]);
});

Deno.test("待送秒數上限跟設定表秒數上限一致：設定改大，後台也要一起改", () => {
  const m = sql.match(/check \(gap_seconds between 0 and (\d+)\)/);
  assert(m);
  assertEquals(Number(m[1]) * 1000, ROSTER_BELL_DUE_MAX_MS);
  assert(/least\(ceil\(extract\(epoch from v_gap\) \* 1000\)/.test(sql));
});

Deno.test("relay Edge Function：名單回報後把整份回應交給先敲後排補敲的出口，用這台的編號；門鈴種類照舊是 roster、補敲在背景", () => {
  assert(/await ringRosterOf\(rosterBellDeps\(\), me\.id, data\);\n\s*sweepTick\(\);/.test(index));
  assert(/const rosterBellDeps = \(\) => \(\{[^\n]*ring: \(t: string\) => ring\(t, ROSTER_BELL\),[^\n]*background: signal\.background \}\);/.test(index));
});

Deno.test("先敲後排：回應裡的門鈴馬上敲，帶待送秒數才在背景排補敲", async () => {
  const f = fake([{ data: { bell_topics: ["late"] } }]);
  const jobs: Promise<unknown>[] = [];
  const deps = { ...f.deps, background: (p: Promise<unknown>) => { jobs.push(p); } };
  await ringRosterOf(deps, "n1", { bell_topics: ["a", "b", "a"] });
  assertEquals(f.rung, ["a", "b"]);
  assertEquals(jobs.length, 0);
  await ringRosterOf(deps, "n1", { bell_topics: [], bell_due_ms: 900 });
  assertEquals(jobs.length, 1);
  await jobs[0];
  assertEquals(f.rung, ["a", "b", "late"]);
});

Deno.test("先敲後排：門鈴丟例外不往外丟（在背景跑），寫進 log", async () => {
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    const f = fake([]);
    await ringRosterOf({ ...f.deps, ring: () => Promise.reject(new Error("down")), background: () => {} }, "n9", { bell_topics: ["a"] });
  } finally {
    console.error = orig;
  }
  assertEquals(logged.map((l) => l[0]), ["roster bell ring error"]);
});

Deno.test("換頭像、改名的名單鈴：問資料庫要這台帳號的門鈴再敲；資料庫出錯、拒絕、丟例外都不敲、寫進 log、不往外丟", async () => {
  const ok = fake([{ data: { bell_topics: ["t1", "t2"] } }]);
  await askRosterRing({ ...ok.deps, background: () => {} }, "n3");
  assertEquals(ok.calls, [["asn_relay_roster_ring", { p_node: "n3", p_structural: true }]]);
  assertEquals(ok.rung, ["t1", "t2"]);
  const logged: unknown[][] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    for (const reply of [{ data: null, error: { message: "missing function" } }, { data: { error: "not_found" } }]) {
      const f = fake([reply]);
      await askRosterRing({ ...f.deps, background: () => {} }, "n4");
      assertEquals(f.rung, []);
    }
    const thrown = fake([]);
    await askRosterRing({ ...thrown.deps, rpc: () => Promise.reject(new Error("network")), background: () => {} }, "n5");
    assertEquals(thrown.rung, []);
  } finally {
    console.error = orig;
  }
  assertEquals(logged.map((l) => l[0]), ["roster ring failed", "roster ring refused", "roster ring error"]);
});

const actionBody = (name: string) => {
  const a = index.indexOf(`if (action === "${name}" && req.method === "POST")`);
  assert(a > 0, name);
  return index.slice(a, index.indexOf("\n  }\n", a));
};

Deno.test("relay Edge Function：設備頭像、夥伴頭像寫入成功才在背景敲這台帳號的名單鈴；寫入失敗的路徑先回，不敲", () => {
  for (const name of ["set_avatar", "set_partner_avatar"]) {
    const body = actionBody(name);
    const k = body.indexOf("signal.background(askRosterRing(rosterBellDeps(), me.id))");
    assert(k > 0, name);
  }
  const own = actionBody("set_avatar");
  assert(own.indexOf("signal.background(askRosterRing(") > own.lastIndexOf("if (data?.error) return json(400"));
  assert(/if \(r\.status === 200\) signal\.background\(askRosterRing\(rosterBellDeps\(\), me\.id\)\);/.test(actionBody("set_partner_avatar")));
});

Deno.test("relay Edge Function：在線回報（電腦與網頁）把資料庫回應交給先敲後排的出口；設備改名用送出改名的這台敲名單鈴（名單鈴不敲送出的那台，被改名的那台才收得到）", () => {
  const app = index.slice(index.indexOf('if (action === "asn_presence" && req.method === "POST") {'));
  assert(app.slice(0, app.indexOf("pollUpdate(")).includes("signal.background(ringRosterOf(rosterBellDeps(), me.id, data));"));
  assert(index.includes("afterSet: (data) => signal.background(ringRosterOf(rosterBellDeps(), me.id, data))"));
  assert(index.includes("afterRename: () => signal.background(askRosterRing(rosterBellDeps(), me.id))"));
});
