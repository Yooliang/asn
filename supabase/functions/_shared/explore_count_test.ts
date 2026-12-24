import { assertEquals } from "jsr:@std/assert@1";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";
import { EXPLORE_MAX_ITEMS, EXPLORE_PER_HOUR, EXPLORE_PER_MINUTE, handleExploreCount, parseExploreItems } from "./explore_count.ts";
import { TtsLimiter } from "./tts.ts";

const TENANT = "0b6f3c1e-8d2a-4c57-9e41-5a7d2f90c3b8";
const one = { items: [{ key: "news-1", shows: 1, clicks: 0 }] };

function fake(data: unknown = { ok: true, counted: 1 }) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const deps: EntryFake = { rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data, error: null }); }, ring: () => Promise.resolve() };
  return { deps, calls: () => calls.filter((c) => c.fn.startsWith("asn_relay_explore")) };
}

Deno.test("#6904 內容不對整批不收：多帶欄位、編號格式、重複、次數超過、空的、太多", () => {
  const bad: unknown[] = [
    null, [], {}, { items: [] }, { items: "x" }, { ...one, node: "abc" }, { items: [{ key: "a", shows: 1, clicks: 0, user: "u" }] },
    { items: [{ key: "A", shows: 1 }] }, { items: [{ key: "a b", shows: 1 }] }, { items: [{ key: "", shows: 1 }] }, { items: [{ key: "a".repeat(41), shows: 1 }] },
    { items: [{ key: "a", shows: 1 }, { key: "a", shows: 1 }] },
    { items: [{ key: "a", shows: 6 }] }, { items: [{ key: "a", clicks: 6 }] }, { items: [{ key: "a", shows: -1 }] }, { items: [{ key: "a", shows: 1.5 }] }, { items: [{ key: "a", shows: "1" }] },
    { items: Array.from({ length: EXPLORE_MAX_ITEMS + 1 }, (_, i) => ({ key: `k${i}`, shows: 1 })) },
  ];
  for (const b of bad) assertEquals(parseExploreItems(b), null, JSON.stringify(b)?.slice(0, 80));
  assertEquals(parseExploreItems({ items: [{ key: "ad_1", clicks: 5 }] }), [{ key: "ad_1", shows: 0, clicks: 5 }]);
  assertEquals(parseExploreItems({ items: Array.from({ length: EXPLORE_MAX_ITEMS }, (_, i) => ({ key: `k${i}`, shows: 1 })) })?.length, EXPLORE_MAX_ITEMS);
});

Deno.test("#6904 進入點：沒登入 401；登入後送進資料庫的只有編號和次數，沒有設備和帳號", async () => {
  const f = fake();
  assertEquals((await relayCall(f.deps, null, "explore_count", one)).status, 401);
  const r = await relayCall(f.deps, { tenant: TENANT, node: "NODEX1" }, "explore_count", one);
  assertEquals([r.status, r.body], [200, { ok: true, counted: 1 }]);
  assertEquals(f.calls(), [{ fn: "asn_relay_explore_count", args: { p_items: [{ key: "news-1", shows: 1, clicks: 0 }] } }]);
});

Deno.test("#6904 進入點：同一個來源一分鐘超過次數回 429、不進資料庫；別的來源不受影響", async () => {
  const f = fake();
  for (let i = 0; i < EXPLORE_PER_MINUTE; i++) assertEquals((await relayCall(f.deps, { tenant: TENANT, node: "NODEX2" }, "explore_count", one)).status, 200);
  assertEquals((await relayCall(f.deps, { tenant: TENANT, node: "NODEX2" }, "explore_count", one)).status, 429);
  assertEquals(f.calls().length, EXPLORE_PER_MINUTE);
  assertEquals((await relayCall(f.deps, { tenant: TENANT, node: "NODEX3" }, "explore_count", one)).status, 200);
});

Deno.test("#6904 一小時也有上限，過了一小時才再收", async () => {
  let now = 0;
  const limiter = new TtsLimiter(EXPLORE_PER_MINUTE, EXPLORE_PER_HOUR);
  const send = () => handleExploreCount({ rpc: () => Promise.resolve({ data: { ok: true, counted: 1 }, error: null }), now: () => now, limiter }, "n", one);
  for (let i = 0; i < EXPLORE_PER_HOUR; i++, now += 20_000) assertEquals((await send()).status, 200);
  assertEquals((await send()).status, 429);
  now = 3_600_000 + EXPLORE_PER_HOUR * 20_000;
  assertEquals((await send()).status, 200);
});

Deno.test("#6904 資料庫出錯回 500，記錄裡沒有來源", async () => {
  const logs: string[] = [], real = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  try {
    const r = await handleExploreCount({ rpc: () => Promise.resolve({ data: null, error: { message: "boom" } }), now: () => 0, limiter: { take: () => true } }, "NODE-SECRET", one);
    assertEquals(r.status, 500);
  } finally { console.error = real; }
  assertEquals(logs, ["explore_count failed boom"]);
});
