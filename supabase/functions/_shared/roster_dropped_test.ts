import { assertEquals } from "jsr:@std/assert@1";
import { rosterDropped } from "./roster.ts";

// #2498 PR-2：資料庫丟掉的不合規名單條目（dropped）轉給用戶端前的整理；沒有或壞格式＝空（回應就不帶這個鍵，舊版用戶端行為不變）
Deno.test("rosterDropped：沒有、舊資料庫、壞格式＝空", () => {
  assertEquals(rosterDropped(null), []);
  assertEquals(rosterDropped({ count: 1 }), []);
  assertEquals(rosterDropped({ dropped: "x" }), []);
  assertEquals(rosterDropped({ dropped: [] }), []);
  assertEquals(rosterDropped({ dropped: [null, 3, {}, ["x"]] }), []);
});

// 舊資料庫配新 Edge：舊資料庫的回應不含 dropped → 輸出與舊版相同（{ ok, count }，不帶 dropped）
Deno.test("舊資料庫配新 Edge：輸入不含 dropped 時，對外回應與舊版相同", async () => {
  const oldDbReply = { count: 3, changed: true, bell_topics: ["t"] };
  const dropped = rosterDropped(oldDbReply);
  const out = dropped.length ? { ok: true, count: oldDbReply.count, dropped } : { ok: true, count: oldDbReply.count };
  assertEquals(JSON.stringify(out), JSON.stringify({ ok: true, count: 3 }));
  // relay/index.ts 的回應確實是這個條件式（有 dropped 才帶）
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  assertEquals(src.includes("dropped.length ? { ok: true, count: data.count, dropped } : { ok: true, count: data.count }"), true);
});

Deno.test("rosterDropped：字串陣列，最多 20 筆、每筆 80 字，非字串略過", () => {
  assertEquals(rosterDropped({ dropped: ["甲", "", 3, null, "乙"] }), ["甲", "", "乙"]);
  const big = rosterDropped({ dropped: Array.from({ length: 30 }, () => "z".repeat(500)) });
  assertEquals(big.length, 20);
  assertEquals(big[0].length, 80);
});
