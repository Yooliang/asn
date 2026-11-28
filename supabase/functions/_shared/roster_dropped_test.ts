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

Deno.test("rosterDropped：字串陣列，最多 20 筆、每筆 80 字，非字串略過", () => {
  assertEquals(rosterDropped({ dropped: ["甲", "", 3, null, "乙"] }), ["甲", "", "乙"]);
  const big = rosterDropped({ dropped: Array.from({ length: 30 }, () => "z".repeat(500)) });
  assertEquals(big.length, 20);
  assertEquals(big[0].length, 80);
});
