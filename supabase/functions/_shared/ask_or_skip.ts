import { rpcMissing, type RpcFn } from "./account_me.ts";

export const EXTRA_WAIT_MS = 1500;

export async function askOrSkip(rpc: RpcFn, fn: string, args: Record<string, unknown>, waitMs = EXTRA_WAIT_MS): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), waitMs); });
  try {
    const got = await Promise.race([rpc(fn, args), late]);
    if (got === "late") { console.warn("extra info late", fn); return null; }
    if (!got.error) return got.data;
    if (!rpcMissing(got.error)) console.error("extra info failed", fn, (got.error as { code?: unknown }).code);
  } catch (e) {
    console.error("extra info threw", fn, e instanceof Error ? e.name : typeof e);
  } finally {
    clearTimeout(timer);
  }
  return null;
}
