import { assertEquals } from "jsr:@std/assert@1";
import { handleScreenReadAction, parseAskedScreen, SCREEN_READ_ACTIONS } from "./screen_read.ts";
import { WEB_DENIED_ACTIONS } from "./web_session.ts";

const ID = "89300001-2222-4333-8444-000000000001";
const H = "a".repeat(64);
const me = { id: "wrk9b2" };
const SCREEN = { text: "Do you want to proceed?", options: [{ n: 1, label: "Yes" }, { n: 2, label: "No" }], lang: "zh-Hant" };
const READING = { plain: "它問要不要繼續", options: [{ n: 1, plain: "繼續" }] };

function mk(data: Record<string, unknown> | null) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rung: unknown[] = [];
  const deps = {
    rpc: (fn: string, args: Record<string, unknown>) => (calls.push({ fn, args }), Promise.resolve({ data, error: null })),
    ring: (topic: string, payload?: Record<string, unknown>) => (rung.push([topic, payload]), Promise.resolve()),
  };
  return { deps, calls, rung };
}

Deno.test("#8930 請別台讀：只留認得的欄位，敲那一台的門鈴，頻道秘密不回給問的人", async () => {
  const m = mk({ ok: true, id: ID, bell_topic: "bell-x" });
  const screen = { ...SCREEN, node: "x", options: SCREEN.options.map((o) => ({ ...o, key: "Enter" })) };
  assertEquals(await handleScreenReadAction(m.deps, me, "screen_read_ask", { hash: H, screen }), { status: 200, body: { ok: true, id: ID } });
  assertEquals(m.calls, [{ fn: "asn_relay_screen_read_ask", args: { p_node: me.id, p_hash: H, p_screen: SCREEN } }]);
  assertEquals(m.rung, [["bell-x", { kind: "screen_read" }]]);
  const none = mk({ ok: true, nobody: true });
  assertEquals((await handleScreenReadAction(none.deps, me, "screen_read_ask", { hash: H, screen })).body, { ok: true, nobody: true });
  assertEquals(none.rung, []);
});

Deno.test("#8930 請別台讀：格式不對一律不收，不碰資料庫", async () => {
  const bad: unknown[] = [null, [], { ...SCREEN, text: " " }, { ...SCREEN, text: "長".repeat(8001) }, { ...SCREEN, lang: "a b" }, { ...SCREEN, options: [] }, { ...SCREEN, options: [SCREEN.options[0], SCREEN.options[0]] }, { ...SCREEN, options: [{ n: 0, label: "x" }] }, { ...SCREEN, options: [{ n: 1, label: " " }] }, { ...SCREEN, text: "a\0b" }, { ...SCREEN, text: "a\ud800" }, { ...SCREEN, options: [{ n: 1, label: "a\0b" }] }];
  for (const screen of bad) assertEquals(parseAskedScreen(screen as Record<string, unknown>), null, JSON.stringify(screen)?.slice(0, 40));
  const m = mk({ ok: true });
  assertEquals((await handleScreenReadAction(m.deps, me, "screen_read_ask", { hash: "x", screen: SCREEN })).status, 400);
  for (const action of ["screen_read_answer", "screen_read_get"]) assertEquals((await handleScreenReadAction(m.deps, me, action, { id: "x", reading: READING })).status, 400);
  assertEquals((await handleScreenReadAction(m.deps, me, "screen_read_answer", { id: ID, reading: { plain: "" } })).status, 400);
  assertEquals((await handleScreenReadAction(m.deps, me, "screen_read_answer", { id: ID })).status, 400, "沒帶解讀不當成讀不出來");
  assertEquals(m.calls, []);
});

Deno.test("#8930 讀的那一台：領、答、答不出來；答了就敲問的那一台", async () => {
  const taken = mk({ ok: true, asks: [{ id: ID, screen: SCREEN }] });
  assertEquals((await handleScreenReadAction(taken.deps, me, "screen_read_take", {})).body, { ok: true, asks: [{ id: ID, screen: SCREEN }] });
  const m = mk({ ok: true, bell_topic: "bell-y" });
  assertEquals((await handleScreenReadAction(m.deps, me, "screen_read_answer", { id: ID, reading: READING })).body, { ok: true });
  assertEquals((await handleScreenReadAction(m.deps, me, "screen_read_answer", { id: ID, reading: null })).body, { ok: true });
  assertEquals(m.calls.map((c) => c.args.p_reading), [READING, null]);
  assertEquals(m.rung.length, 2);
  const got = mk({ ok: true, status: "ready", hash: H, reading: READING });
  assertEquals((await handleScreenReadAction(got.deps, me, "screen_read_get", { id: ID })).body, { ok: true, status: "ready", hash: H, reading: READING });
  assertEquals((await handleScreenReadAction(mk({ ok: true, status: "waiting" }).deps, me, "screen_read_get", { id: ID })).body, { ok: true, status: "waiting" });
});

Deno.test("#8930 網頁版叫不到這幾個動作", () => {
  for (const a of SCREEN_READ_ACTIONS) assertEquals(WEB_DENIED_ACTIONS.has(a), true, a);
});
