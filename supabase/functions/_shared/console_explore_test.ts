import { assert, assertEquals } from "jsr:@std/assert@1";
import { withProblems } from "./console_explore.ts";
import { handleConsole } from "./console_gate.ts";

const cats = { news: [], products: [{ key: "sweet", label: "甜點" }] };
const good = { key: "a", title: "可頌", url: "https://example.com/a", lang: "zh-Hant", start: "2026-12-24", category: "sweet", shop: "店", price: 5, currency: "TWD", affiliate: false };
const answer = (...items: Record<string, unknown>[]) => ({ ok: true, result: { kind: "products", cats, total: 9, entries: items.map((item) => ({ item, status: "draft" })) } });

Deno.test("#7397 每一筆都列出還缺什麼才能上架；欄位齊的是空的，其他內容原樣", () => {
  const { url: _, price: __, ...half } = good;
  const out = withProblems("explore_list", answer(good, half, { key: "b" })) as { ok: boolean; result: { total: number; entries: { status: string; problems: string[] }[] } };
  assertEquals([out.ok, out.result.total, out.result.entries[0]], [true, 9, { item: good, status: "draft", state: "draft", problems: [] } as never]);
  assertEquals(out.result.entries[1].problems, ["網址只收 https", "price 要是數字"]);
  assert(out.result.entries[2].problems.includes("少了 title") && out.result.entries[2].problems.length > 5);
});

Deno.test("#7397 不是內容的動作、刪除的回應：不動", () => {
  for (const [action, data] of [["log_list", { ok: true, result: { entries: [{ id: 1 }] } }], ["explore_delete", { ok: true, result: { deleted: "a" } }], [undefined, null], ["explore_get", {}]] as const) assertEquals(withProblems(action, data), data);
});

Deno.test("#7397 從後台入口問一筆，回應裡就有還缺什麼", async () => {
  const deps = {
    origins: ["https://console.example.com"],
    verifyJwt: () => Promise.resolve({ id: "11111111-1111-4111-8111-111111111111", email: null, name: null }),
    putImage: () => Promise.resolve(false),
    rpc: () => Promise.resolve({ data: answer({ ...good, url: "http://example.com" }), error: null }),
  };
  const req = new Request("https://x.test/relay?action=console", { method: "POST", headers: { origin: deps.origins[0], "x-asn-user": "Bearer good-token-0123456789abcdef" }, body: '{"do":"explore_get","args":{}}' });
  assertEquals((await (await handleConsole(deps, req)).json()).result.entries[0].problems, ["網址只收 https"]);
});

Deno.test("#7397 後台用的檢查跟 App 讀內容檔的那一支一字不差", () => {
  const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url)).replaceAll("\r\n", "\n");
  assertEquals(read("./explore_rules.mjs"), read("../../../app/ui/lib/explore/explore-content.mjs"));
});

Deno.test("#7403 每一筆回現在的狀態：草稿、排好時間、上架中、過期、已下架", () => {
  const item = { ...good, start: "2026-12-25T09:30+08:00", end: "2026-12-25T18:00+08:00" };
  const data = { ok: true, result: { kind: "products", cats, entries: ["draft", "listed", "unlisted"].map((status) => ({ item, status })) } };
  const at = (now: string) => (withProblems("explore_list", data, Date.parse(now)) as { result: { entries: { state: string }[] } }).result.entries.map((e) => e.state);
  assertEquals(at("2026-12-25T01:29:59Z"), ["draft", "scheduled", "unlisted"]);
  assertEquals(at("2026-12-25T01:30:00Z"), ["draft", "live", "unlisted"]);
  assertEquals(at("2026-12-25T10:00:00Z"), ["draft", "ended", "unlisted"]);
});

Deno.test("#7418 標了有分潤卻沒選平台：算還不能上架；選了或本來就沒有分潤的不算", () => {
  const ask = (item: Record<string, unknown>, affiliate_network: unknown, kind = "products") =>
    (withProblems("explore_get", { ok: true, result: { kind, cats, entries: [{ item, affiliate_network }] } }) as { result: { entries: { problems: string[] }[] } }).result.entries[0].problems;
  assertEquals(ask({ ...good, affiliate: true }, null), ["標了有分潤，還沒選分潤平台"]);
  assertEquals([ask({ ...good, affiliate: true }, "shopee"), ask(good, null), ask(good, "none")], [[], [], []]);
  assert(!ask({ affiliate: true }, null, "ads").includes("標了有分潤，還沒選分潤平台"));
});
