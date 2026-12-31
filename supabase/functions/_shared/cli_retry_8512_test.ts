import { assertEquals } from "jsr:@std/assert@1";
import { handleNodeRoomAction, type RoomDeps } from "./rooms.ts";

const ID = "22222222-2222-2222-2222-222222222222";
const KEY = "33333333-3333-4333-8333-333333333333";
const AI = "p_" + "a1".repeat(10);
type Call = { fn: string; args: Record<string, unknown> };

const node = (reply: unknown, oldDatabase = false) => {
  const calls: Call[] = [], rung: string[] = [], pushed: number[] = [];
  const deps: RoomDeps = {
    rpc: (fn, args) => {
      calls.push({ fn, args });
      return Promise.resolve(oldDatabase && "p_client_id" in args ? { data: null, error: { code: "PGRST202" } } : { data: reply, error: null });
    },
    ring: (t) => { rung.push(t); return Promise.resolve(); }, rosterHas: () => Promise.resolve(true),
    afterPost: (_, seq) => { pushed.push(Number(seq)); },
  };
  return { deps, calls, rung, pushed };
};
const asks = {
  room_confirm_request: { room: "g1", as_agent: "財務", kind: "spend", summary: "付款 3 萬" },
  room_confirm_status: { as_agent: "財務", id: ID, consume: true },
};
const run = (deps: RoomDeps, action: string, p: Record<string, unknown>) => handleNodeRoomAction(deps, { id: "W" }, action, p);

Deno.test("#8512 請主人確認與查放行：編號原樣交給資料庫；格式不對回 400 不打資料庫；沒帶就跟以前一樣", async () => {
  for (const [action, p] of Object.entries(asks)) {
    const t = node({ id: ID, status: "approved" });
    assertEquals((await run(t.deps, action, { ...p, client_id: KEY.toUpperCase() })).status, 200);
    assertEquals(t.calls.map((c) => c.args.p_client_id), [KEY], action);
    const bad = node({});
    assertEquals([await run(bad.deps, action, { ...p, client_id: "x" }), bad.calls.length], [{ status: 400, body: { error: "bad_client_id" } }, 0], action);
    const plain = node({ id: ID, status: "approved" });
    await run(plain.deps, action, p);
    assertEquals(plain.calls.map((c) => "p_client_id" in c.args), [false], action);
  }
});

Deno.test("#8512 資料庫還沒更新：退回不帶編號再叫一次，照常能用", async () => {
  for (const [action, p] of Object.entries(asks)) {
    const t = node({ id: ID, status: "approved" }, true);
    const r = await run(t.deps, action, { ...p, client_id: KEY });
    assertEquals([r.status, r.body.status, t.calls.map((c) => "p_client_id" in c.args)], [200, "approved", [true, false]], action);
  }
});

Deno.test("#8512 請主人確認重送：回原本那張，不再敲門鈴、不再推播", async () => {
  const p = { ...asks.room_confirm_request, client_id: KEY };
  const row = { id: ID, short: "22222222", seq: 8, status: "pending" };
  const first = node({ ...row, bell_topics: ["b"] });
  const again = node({ ...row, duplicate: true });
  assertEquals([await run(first.deps, "room_confirm_request", p), first.rung, first.pushed], [{ status: 200, body: row }, ["b"], [8]]);
  assertEquals([await run(again.deps, "room_confirm_request", p), again.rung, again.pushed], [{ status: 200, body: row }, [], []]);
});

Deno.test("#8512 執行卡已經開過：新版拿得到短碼與當時的摘要，舊版照舊 409；別的錯不受影響", async () => {
  const ask = { room: "g1", partner_id: AI, seq: 7, summary: "改首頁標題" };
  const old = { error: "already_requested", id: ID, short: "22222222", seq: 8, status: "pending", summary: "改首頁標題" };
  const { error: _, ...row } = old;
  const t = node(old);
  assertEquals([await run(t.deps, "room_card_request", { ...ask, again: true }), t.rung, t.pushed], [{ status: 200, body: { ...row, repeat: true } }, [], []]);
  for (const again of [undefined, false, "1"]) {
    assertEquals(await run(node(old).deps, "room_card_request", { ...ask, again }), { status: 409, body: { error: "already_requested" } });
  }
  assertEquals((await run(node({ error: "already_requested" }).deps, "room_card_request", { ...ask, again: true })).status, 409);
  assertEquals((await run(node({ error: "card_empty" }).deps, "room_card_request", { ...ask, again: true })).status, 409);
});
