// 呼叫資料庫函式、把錯誤轉成回應。各檔的錯誤碼對照表不同，所以 fail 由呼叫端帶進來。
// deno-lint-ignore no-explicit-any
type Json = any;
type RpcDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }> };

/** emptyAsObject：資料庫回空值時給 {}（呼叫端直接讀欄位用）；不給就原樣回 */
export function rpcCall<R>(fail: (code: string) => R, emptyAsObject = false) {
  return async (deps: RpcDeps, fn: string, args: Record<string, unknown>): Promise<{ data: Json } | R> => {
    const { data, error } = await deps.rpc(fn, args);
    if (error) {
      console.error(fn, error); // 只記錯誤，不記參數：有些參數裡是畫面全文
      return fail("internal");
    }
    if (data && typeof data === "object" && !Array.isArray(data) && typeof data.error === "string") return fail(data.error);
    return { data: emptyAsObject ? data ?? {} : data };
  };
}
