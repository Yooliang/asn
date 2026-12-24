import { assertEquals } from "jsr:@std/assert@1";
import { runChecked } from "./console_publish.ts";

const DOC = {
  version: 1, rev: 3, published_at: "2026-12-25T00:00:00Z", news_categories: [], product_categories: [{ key: "sweet", label: "甜點" }], news: [], ads: [],
  products: [{ key: "a", title: "可頌", url: "https://shop.test.tw/a", lang: "zh-Hant", start: "2026-12-25", category: "sweet", shop: "小店", price: 10, currency: "TWD", affiliate: false }],
};
const rig = (draft: Record<string, unknown> = {}, refuse?: { status: number; body: unknown }) => {
  const calls: [string, unknown][] = [];
  const run = (action: string, args: unknown) => {
    calls.push([action, args]);
    if (refuse) return Promise.resolve(refuse);
    return Promise.resolve({ data: { ok: true, result: action === "explore_check" ? { live_rev: 2, digest: "d1", doc: DOC, unmarked: [], ...draft } : { rev: 3 } } });
  };
  return { calls, run };
};

Deno.test("#7405 別的動作原樣交給資料庫，參數不動", async () => {
  const r = rig();
  await runChecked(r.run, "explore_list", { kind: "ads" });
  assertEquals(r.calls, [["explore_list", { kind: "ads" }]]);
});

Deno.test("#7405 發佈前用嚴格規則重查一次；送進資料庫的檢查記號是這裡算的，呼叫端自己帶的不算", async () => {
  const r = rig();
  const out = await runChecked(r.run, "explore_publish", { live_rev: 2, digest: "d0", checked: "d0", extra: 1 });
  assertEquals(r.calls, [["explore_check", {}], ["explore_publish", { live_rev: 2, digest: "d0", checked: "d1" }]]);
  assertEquals(out, { data: { ok: true, result: { rev: 3 } } });
});

Deno.test("#7405 有一筆不對就整份不發，說得出哪一筆、哪一欄；資料庫的發佈沒有被叫到", async () => {
  const bad = [
    [{ price: "十元" }, "products 第 1 筆（a）：price 要是數字"],
    [{ affiliate: undefined }, "products 第 1 筆（a）：affiliate 要寫 true 或 false"],
    [{ sample: true }, "products 第 1 筆（a）：這是範例，不能上架"],
    [{ url: "http://shop.test.tw/a" }, "products 第 1 筆（a）：網址只收 https"],
  ] as const;
  for (const [patch, why] of bad) {
    const r = rig({ doc: { ...DOC, products: [{ ...DOC.products[0], ...patch }] } });
    const out = await runChecked(r.run, "explore_publish", { live_rev: 2, digest: "d1" }) as { status: number; body: { error: string; problems: string[] } };
    assertEquals([out.status, out.body.error, out.body.problems], [400, "has_problems", [why]]);
    assertEquals(r.calls.map((c) => c[0]), ["explore_check"]);
  }
});

Deno.test("#7405 有分潤代號卻沒標「有分潤」，發不出去", async () => {
  const r = rig({ unmarked: ["a"] });
  const out = await runChecked(r.run, "explore_publish", {}) as { status: number; body: { problems: string[] } };
  assertEquals([out.status, out.body.problems, r.calls.length], [400, ["products（a）：有分潤代號，卻沒有標「有分潤」"], 1]);
});

Deno.test("#7405 發佈前先看：回這次改了什麼，也回還有哪些不對", async () => {
  const r = rig({ changes: { categories: false }, unmarked: ["a"] });
  const out = await runChecked(r.run, "explore_check", { x: 1 }) as { data: { result: { problems: string[]; changes: unknown; digest: string } } };
  assertEquals([out.data.result.problems.length, out.data.result.changes, out.data.result.digest], [1, { categories: false }, "d1"]);
});

Deno.test("#7405 沒有權限：第一步就被擋，不往下", async () => {
  const no = { status: 403, body: { error: "no_permission" } };
  const r = rig({}, no);
  assertEquals([await runChecked(r.run, "explore_publish", {}), r.calls.length], [no, 1]);
});

Deno.test("#7418 標了有分潤卻沒選平台，發不出去；其他都對的照舊能發", async () => {
  const r = rig({ no_network: ["a"] });
  const out = await runChecked(r.run, "explore_publish", {}) as { status: number; body: { problems: string[] } };
  assertEquals([out.status, out.body.problems, r.calls.length], [400, ["products（a）：標了有分潤，還沒選分潤平台"], 1]);
  const ok = rig({ no_network: [] });
  assertEquals("data" in await runChecked(ok.run, "explore_publish", {}), true);
});
