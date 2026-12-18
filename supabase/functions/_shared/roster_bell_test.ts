import { assert, assertEquals } from "jsr:@std/assert@1";
import { flushRosterBellLater, ROSTER_BELL_DUE_MAX_MS, ROSTER_BELL_MARGIN_MS, rosterBellDueMs, scheduleRosterBellFlush } from "./roster_bell.ts";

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

Deno.test("relay Edge Function：名單回報後先敲這次的門鈴，再把整份回應交給排補敲，用這台的編號、背景執行、門鈴種類照舊是 roster", () => {
  const i = index.indexOf("rosterBellTopics(data)");
  const k = index.indexOf("scheduleRosterBellFlush(");
  assert(i > 0 && k > i);
  assert(/const ringRoster = \(t: string\) => ring\(t, ROSTER_BELL\);\n\s*for \(const t of rosterBellTopics\(data\)\) await ringRoster\(t\);\n\s*scheduleRosterBellFlush\(\{[^\n]*ring: ringRoster,[^\n]*background: signal\.background \}, me\.id, data\);/.test(index));
});
