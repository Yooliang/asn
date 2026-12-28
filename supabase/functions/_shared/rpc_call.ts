import { rpcMissing } from "./account_me.ts";

// deno-lint-ignore no-explicit-any
type Json = any;
type RpcDeps = { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: Json; error: unknown }> };

export function rpcCall<R>(fail: (code: string) => R, emptyAsObject = false, codeOnly = false) {
  return async (deps: RpcDeps, fn: string, args: Record<string, unknown>, before?: Record<string, unknown>): Promise<{ data: Json } | R> => {
    let { data, error } = await deps.rpc(fn, args);
    if (error && before && rpcMissing(error)) ({ data, error } = await deps.rpc(fn, before));
    if (error) {
      if (codeOnly) {
        const code = (error as { code?: unknown } | null)?.code;
        console.error(fn, typeof code === "string" ? code : "error");
      } else console.error(fn, error);
      return fail("internal");
    }
    if (data && typeof data === "object" && !Array.isArray(data) && typeof data.error === "string") return fail(data.error);
    return { data: emptyAsObject ? data ?? {} : data };
  };
}

type Args = Record<string, unknown>;

export const againArgs = (args: Args, again: unknown): [Args, Args?] => again === true ? [{ ...args, p_again: true }, args] : [args];
