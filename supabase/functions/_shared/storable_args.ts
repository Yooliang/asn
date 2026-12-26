type RpcClient = { rpc: (fn: string, args?: Record<string, unknown>) => unknown };

const storableString = (s: string): string => s.replaceAll("\u0000", "\ufffd").toWellFormed();

export function storableArgs<T>(v: T): T {
  if (typeof v === "string") return storableString(v) as T;
  if (Array.isArray(v)) return v.map(storableArgs) as T;
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [storableString(k), storableArgs(x)])) as T;
  }
  return v;
}

export function withStorableArgs<C extends object>(client: C): C {
  const { rpc } = client as unknown as RpcClient;
  return Object.assign(client, { rpc: (fn: string, args?: Record<string, unknown>) => rpc.call(client, fn, storableArgs(args)) });
}
