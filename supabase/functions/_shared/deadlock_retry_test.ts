import { assertEquals } from "jsr:@std/assert@1";
import { DEADLOCK_TRIES, withDeadlockRetry } from "./deadlock_retry.ts";

const locked = { data: null, error: { code: "40P01", message: "deadlock detected" } };
const ok = { data: { seq: 7 }, error: null };

function client(replies: unknown[]) {
  const calls: unknown[] = [];
  return {
    calls,
    url: "https://x.test",
    rpc(fn: string, args?: Record<string, unknown>) {
      calls.push([this.url, fn, args]);
      return Promise.resolve(replies[calls.length - 1] ?? locked);
    },
  };
}
const waits: number[] = [];
const sleep = (ms: number) => { waits.push(ms); return Promise.resolve(); };

Deno.test("兩個動作互相卡住、資料庫取消其中一個時，自動重做；參數原樣、呼叫的還是同一個連線", async () => {
  const c = client([locked, ok]);
  waits.length = 0;
  const db = withDeadlockRetry(c, sleep, () => 0.5);
  assertEquals(await db.rpc("asn_relay_room_post", { p_room: "r1" }), ok);
  assertEquals(c.calls, [["https://x.test", "asn_relay_room_post", { p_room: "r1" }], ["https://x.test", "asn_relay_room_post", { p_room: "r1" }]]);
  assertEquals(waits, [60]);
});

Deno.test("一直卡住就照實回錯誤，不會無限重做", async () => {
  const c = client([]);
  assertEquals(await withDeadlockRetry(c, sleep).rpc("asn_relay_send"), locked);
  assertEquals(c.calls.length, DEADLOCK_TRIES);
});

Deno.test("其他錯誤與正常回應都不重做：可能已經寫進去了，重做會變兩份", async () => {
  for (const r of [ok, { data: { error: "not_member" }, error: null }, { data: null, error: { code: "23505" } }, { data: null, error: { code: "57014" } }, { data: null, error: { message: "fetch failed" } }]) {
    const c = client([r, ok]);
    assertEquals(await withDeadlockRetry(c, sleep).rpc("asn_relay_send", {}), r);
    assertEquals(c.calls.length, 1);
  }
});

Deno.test("relay 的資料庫連線都從這裡包過，沒有另外開一個不會重做的", async () => {
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assertEquals([...src.matchAll(/^const (\w+) = .*createClient\(/gm)].map((m) => m[0]), ["const db = withStorableArgs(withDeadlockRetry(createClient("]);
  assertEquals(/\brpc\([^()]*\)\s*\.(single|maybeSingle|select|order|limit)\b/.test(src), false);
});
