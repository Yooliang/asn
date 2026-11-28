import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleMuxResumeNotice } from "./mux_down_notice.ts";

// #2506：mux_resume_notice 名字壞的只丟那一個。資料庫函式用 fake rpc 代替，記下收到的參數。
type Call = { fn: string; args: Record<string, unknown> };
function fakeRpc(reply: unknown = { ok: true, notify: "sent", bell_topics: ["t1", "t1", ""] }, error: unknown = null) {
  const calls: Call[] = [];
  return { calls, rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error }); } };
}
const me = { id: "node-a" };

Deno.test("t2506 一個名字超長加兩個正常：兩個正常的照收、dropped 列出那一個、回成功", async () => {
  const f = fakeRpc();
  const long = "長".repeat(65);
  const r = await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 4, resumed: 1, failed: ["甲", long, "乙"] });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, notify: "sent", dropped: [long.slice(0, 65)] });
  assertEquals(f.calls.length, 1);
  assertEquals(f.calls[0].fn, "asn_relay_mux_resume_notice");
  // 人數對得上資料庫的檢查：筆數不變，被丟的占位成空字串（資料庫清名字時會略過）
  assertEquals(f.calls[0].args, { p_node: "node-a", p_count: 4, p_resumed: 1, p_failed: ["甲", "", "乙"] });
  assertEquals(r.bellTopics, ["t1"]);
});

Deno.test("t2506 dropped 每筆截 80 字、最多 20 筆；非字串與空字串也算壞的", async () => {
  const f = fakeRpc();
  const failed = [...Array(25).keys()].map(() => "x".repeat(100));
  const r = await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 25, resumed: 0, failed });
  const d = (r.body as { dropped: string[] }).dropped;
  assertEquals(d.length, 20);
  assert(d.every((s) => s.length === 80));
  assertEquals((f.calls[0].args.p_failed as string[]).length, 25);
  const g = fakeRpc();
  const r2 = await handleMuxResumeNotice({ rpc: g.rpc }, me, { count: 3, resumed: 0, failed: [1, "", "丙"] });
  assertEquals((r2.body as { dropped: string[] }).dropped, ["", ""]);
  assertEquals(g.calls[0].args.p_failed, ["", "", "丙"]);
});

Deno.test("t2506 全部正常：回應與原本一模一樣，不帶 dropped，交給資料庫的名單原樣", async () => {
  const f = fakeRpc();
  const r = await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 3, resumed: 1, failed: ["甲", "乙"] });
  assertEquals(r.status, 200);
  assertEquals(r.body, { ok: true, notify: "sent" });
  assert(!("dropped" in (r.body as object)));
  assertEquals(f.calls[0].args.p_failed, ["甲", "乙"]);
});

Deno.test("t2506 名字全部壞：照樣通知（人數仍有效），名單全是占位，回 dropped", async () => {
  const f = fakeRpc();
  const bad = "x".repeat(70);
  const r = await handleMuxResumeNotice({ rpc: f.rpc }, me, { count: 2, resumed: 0, failed: [bad, ""] });
  assertEquals(r.status, 200);
  assertEquals(f.calls.length, 1, "要呼叫資料庫寄通知，不能整份消失");
  assertEquals(f.calls[0].args, { p_node: "node-a", p_count: 2, p_resumed: 0, p_failed: ["", ""] });
  assertEquals((r.body as { dropped: string[] }).dropped, [bad, ""]);
});

Deno.test("t2506 整份層級的錯誤照舊整份拒絕，不碰資料庫", async () => {
  const bad: unknown[] = [
    null, 1, "x", {},
    { count: 0, resumed: 0, failed: [] }, { count: 101, resumed: 0, failed: [] }, { count: 1.5, resumed: 0, failed: [] },
    { count: 2, resumed: 3, failed: [] }, { count: 2, resumed: -1, failed: ["a", "b", "c"] },
    { count: 2, resumed: 1, failed: "丙" }, { count: 2, resumed: 1 }, { count: 2, resumed: 1, failed: {} },
    { count: 3, resumed: 2, failed: [] }, { count: 2, resumed: 2, failed: ["多"] },
    { count: 100, resumed: 0, failed: Array(101).fill("a") },
  ];
  for (const b of bad) {
    const f = fakeRpc();
    const r = await handleMuxResumeNotice({ rpc: f.rpc }, me, b);
    assertEquals(r.status, 400, JSON.stringify(b));
    assertEquals(r.body, { error: "bad_request" });
    assertEquals(f.calls.length, 0);
  }
});

Deno.test("t2506 資料庫回 forbidden／錯誤碼／例外的對應不變", async () => {
  const ok = { count: 1, resumed: 0, failed: ["甲"] };
  const a = await handleMuxResumeNotice({ rpc: fakeRpc({ error: "forbidden" }).rpc }, me, ok);
  assertEquals([a.status, a.body], [403, { error: "forbidden" }]);
  const b = await handleMuxResumeNotice({ rpc: fakeRpc({ error: "bad_request" }).rpc }, me, ok);
  assertEquals([b.status, b.body], [400, { error: "bad_request" }]);
  const quiet = console.error;
  console.error = () => {};
  try {
    const c = await handleMuxResumeNotice({ rpc: fakeRpc(null, { code: "XX000", message: "boom" }).rpc }, me, ok);
    assertEquals([c.status, c.body], [500, { error: "internal" }]);
  } finally { console.error = quiet; }
  const d = await handleMuxResumeNotice({ rpc: fakeRpc({ ok: true }).rpc }, me, ok);
  assertEquals(d.body, { ok: true, notify: "skipped" });
});

Deno.test("t2506 守門：log 裡不出現名字原文（只有節點、筆數、原因代碼）", async () => {
  const lines: string[] = [];
  const saved = { info: console.info, warn: console.warn, error: console.error, log: console.log };
  const grab = (...a: unknown[]) => { lines.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")); };
  console.info = grab; console.warn = grab; console.error = grab; console.log = grab;
  const secret = "祕密夥伴名字".repeat(20);
  const good = "正常夥伴甲";
  try {
    await handleMuxResumeNotice({ rpc: fakeRpc({ ok: true, notify: "failed", bell_topics: [] }).rpc }, me, { count: 3, resumed: 1, failed: [secret, good] });
    await handleMuxResumeNotice({ rpc: fakeRpc({ ok: true, notify: "rate_limited" }).rpc }, me, { count: 3, resumed: 1, failed: [secret, good] });
    await handleMuxResumeNotice({ rpc: fakeRpc(null, { code: "XX000", message: `bad value ${secret} ${good}` }).rpc }, me, { count: 3, resumed: 1, failed: [secret, good] });
  } finally { Object.assign(console, saved); }
  assert(lines.length >= 3, "要有 log 才有意義");
  for (const l of lines) {
    assert(!l.includes("祕密") && !l.includes(good), `log 不該含名字：${l}`);
  }
  assert(lines.some((l) => l.includes("dropped") && l.includes("node-a") && l.includes("bad_name")));
});
