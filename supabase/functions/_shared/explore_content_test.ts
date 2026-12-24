import { assertEquals } from "jsr:@std/assert@1";
import { type EntryFake, relayCall } from "./relay_entry_testkit.ts";
import { readExplore } from "../../../app/ui/lib/explore/explore-content.mjs";
import { createExploreContent, EXPLORE_EMPTY, EXPLORE_MEMO_MS } from "./explore_content.ts";

const doc = { version: 1, rev: 7, products: [{ key: "p-1" }] };
const ok = (rev = 7) => ({ data: { rev, doc: rev > 1 ? { ...doc, rev } : null }, error: null });

Deno.test("#7404 有發佈過：回那一版和它的標記；沒發佈過：回一份空的，不是錯誤", async () => {
  const r = await createExploreContent({ rpc: () => Promise.resolve(ok()), now: () => 0 })();
  assertEquals([r.status, r.headers.get("etag"), r.headers.get("cache-control"), await r.json()], [200, '"r7"', "public, max-age=60", doc]);
  const none = await createExploreContent({ rpc: () => Promise.resolve(ok(1)), now: () => 0 })();
  const text = await none.text();
  assertEquals([none.status, none.headers.get("etag"), JSON.parse(text)], [200, '"r1"', EXPLORE_EMPTY]);
  const read = readExplore(text) as { ok: boolean; ad: unknown; news: unknown[]; products: unknown[]; dropped: unknown[] };
  assertEquals([read.ok, read.ad, read.news, read.products, read.dropped], [true, null, [], [], []], "App 讀得進去，不當成錯誤");
});

Deno.test("#7404 同時來一百個只問資料庫一次；過了五秒才再問", async () => {
  let n = 0, now = 0;
  const get = createExploreContent({ rpc: () => { n++; return Promise.resolve(ok()); }, now: () => now });
  const all = await Promise.all(Array.from({ length: 100 }, get));
  assertEquals([n, new Set(all.map((r) => r.status)).size], [1, 1]);
  now = EXPLORE_MEMO_MS - 1;
  await get();
  assertEquals(n, 1);
  now = EXPLORE_MEMO_MS;
  await get();
  assertEquals(n, 2);
});

Deno.test("#7404 資料庫壞掉或資料不對回 503、不准記住，下一次馬上重問", async () => {
  const real = console.error;
  console.error = () => {};
  try {
    const answers: { data: unknown; error: unknown }[] = [{ data: null, error: { message: "x" } }, { data: { rev: "7", doc }, error: null }, { data: null, error: null }, { data: { rev: 1, doc }, error: null }, { data: { rev: 7, doc: null }, error: null }, ok()];
    const get = createExploreContent({ rpc: () => Promise.resolve(answers.shift()!), now: () => 0 });
    for (let i = 0; i < 5; i++) {
      const r = await get();
      assertEquals([r.status, r.headers.get("cache-control"), r.headers.get("etag")], [503, "no-store", null]);
    }
    assertEquals((await get()).status, 200);
  } finally { console.error = real; }
});

Deno.test("#7404 進入點：只收讀取，寫入的方法回 405、不碰資料庫", async () => {
  let n = 0;
  const f: EntryFake = { rpc: () => { n++; return Promise.resolve(ok()); }, ring: () => Promise.resolve() };
  assertEquals((await relayCall(f, null, "explore_content", {}, {})).status, 405);
  assertEquals(n, 0);
});
