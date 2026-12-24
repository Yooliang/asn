import { type AttachDeps, sweepExpired } from "./attachments.ts";

export const SWEEP_EVERY_MS = 3 * 60 * 60 * 1000;
export const SWEEP_BATCH = 100;
export const SWEEP_ROUNDS = 5;

export function createSweepTick(deps: AttachDeps, opts: { now: () => number; background: (p: Promise<unknown>) => void }): () => boolean {
  let next = 0;
  return () => {
    if (opts.now() < next) return false;
    next = opts.now() + SWEEP_EVERY_MS;
    opts.background((async () => {
      for (let i = 0; i < SWEEP_ROUNDS; i++) {
        if (await sweepExpired(deps, SWEEP_BATCH) < SWEEP_BATCH) return;
      }
    })());
    return true;
  };
}
