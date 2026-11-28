import { assertEquals } from "jsr:@std/assert@1";
import { rosterDropped } from "./roster.ts";

// #2498 PR-2：資料庫丟掉的不合規名單條目（dropped）轉給用戶端前的整理；沒有或壞格式＝空（回應就不帶這個鍵，舊版用戶端行為不變）
Deno.test("rosterDropped：沒有、舊資料庫、壞格式＝空", () => {
  assertEquals(rosterDropped(null), []);
  assertEquals(rosterDropped({ count: 1 }), []);
  assertEquals(rosterDropped({ dropped: "x" }), []);
  assertEquals(rosterDropped({ dropped: [] }), []);
  assertEquals(rosterDropped({ dropped: [null, 3, "s", {}, { reason: 5 }] }), []);
});

Deno.test("rosterDropped：保留 name／name_len／reason，名字最多 80 字、最多 100 筆", () => {
  assertEquals(rosterDropped({ dropped: [{ name: "甲", name_len: 61, reason: "too_long" }, { name: null, name_len: null, reason: "bad_name" }] }), [
    { name: "甲", name_len: 61, reason: "too_long" },
    { name: null, name_len: null, reason: "bad_name" },
  ]);
  const big = rosterDropped({ dropped: Array.from({ length: 150 }, () => ({ name: "z".repeat(500), name_len: 500, reason: "too_long" })) });
  assertEquals(big.length, 100);
  assertEquals(big[0].name?.length, 80);
});
