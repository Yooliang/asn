import { assertEquals } from "jsr:@std/assert@1";
import { rpcCall } from "./rpc_call.ts";

const fail = (code: string) => ({ status: 400, body: { error: code } });
const deps = (data: unknown, error: unknown = null) => ({ rpc: () => Promise.resolve({ data, error }) });

Deno.test("資料庫回空值：要補 {} 的呼叫端拿到 {}，其餘原樣", async () => {
  assertEquals(await rpcCall(fail, true)(deps(null), "f", {}), { data: {} });
  assertEquals(await rpcCall(fail)(deps(null), "f", {}), { data: null });
});

Deno.test("連線錯誤回 internal；資料庫回的錯誤碼照轉；陣列結果不當成錯誤", async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    assertEquals(await rpcCall(fail)(deps(null, { code: "x" }), "f", {}), fail("internal"));
  } finally {
    console.error = orig;
  }
  assertEquals(await rpcCall(fail, true)(deps({ error: "not_found" }), "f", {}), fail("not_found"));
  assertEquals(await rpcCall(fail)(deps([{ error: "x" }]), "f", {}), { data: [{ error: "x" }] });
});
