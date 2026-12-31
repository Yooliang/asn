import { assertEquals } from "jsr:@std/assert@1";
import type { RpcFn } from "./account_me.ts";
import { askOrSkip } from "./ask_or_skip.ts";

Deno.test("#1917 有就好的資料：問得到就給，出錯、丟例外、太久都當沒有", async () => {
  assertEquals(await askOrSkip(() => Promise.resolve({ data: { a: 1 }, error: null }), "f", {}), { a: 1 });
  assertEquals(await askOrSkip(() => Promise.resolve({ data: null, error: { message: "boom" } }), "f", {}), null);
  assertEquals(await askOrSkip(() => Promise.reject(new Error("down")), "f", {}), null);
  let release = () => {};
  const slow: RpcFn = () => new Promise((done) => { release = () => done({ data: { a: 1 }, error: null }); });
  assertEquals(await askOrSkip(slow, "f", {}, 5), null);
  release();
});
