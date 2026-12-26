type Reply = { data: unknown; error: unknown };
type RpcClient = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<Reply> };

const DEADLOCK = "40P01";
export const DEADLOCK_TRIES = 3;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export function withDeadlockRetry<C extends object>(client: C, sleep: (ms: number) => Promise<void> = wait, random: () => number = Math.random): C {
  const { rpc } = client as unknown as RpcClient;
  const retrying = async (fn: string, args?: Record<string, unknown>): Promise<Reply> => {
    for (let tried = 1;; tried++) {
      const r = await rpc.call(client, fn, args);
      if ((r.error as { code?: unknown } | null)?.code !== DEADLOCK || tried >= DEADLOCK_TRIES) return r;
      console.warn("deadlock_retry", fn, tried);
      await sleep(20 + Math.floor(random() * 80));
    }
  };
  return Object.assign(client, { rpc: retrying });
}
