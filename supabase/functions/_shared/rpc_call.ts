// 呼叫資料庫函式、把錯誤轉成回應。各檔的錯誤碼對照表不同，所以 fail 由呼叫端帶進來。
// deno-lint-ignore no-explicit-any
type Json = any;
type RpcDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }> };

export function rpcCall<R>(fail: (code: string, data?: Json) => R, emptyAsObject = false, codeOnly = false) {
  return async (deps: RpcDeps, fn: string, args: Record<string, unknown>): Promise<{ data: Json } | R> => {
    const { data, error } = await deps.rpc(fn, args);
    if (error) {
      if (codeOnly) {
        const code = (error as { code?: unknown } | null)?.code;
        console.error(fn, typeof code === "string" ? code : "error");
      } else console.error(fn, error);
      return fail("internal");
    }
    if (data && typeof data === "object" && !Array.isArray(data) && typeof data.error === "string") return fail(data.error, data);
    return { data: emptyAsObject ? data ?? {} : data };
  };
}
