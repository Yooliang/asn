import { rosterBellTopics } from "./roster.ts";

export const ROSTER_BELL_DUE_MAX_MS = 60000;
export const ROSTER_BELL_MARGIN_MS = 300;

export type RosterBellFlushDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  ring: (topic: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
};

export function rosterBellDueMs(data: unknown): number | null {
  const v = (data as { bell_due_ms?: unknown } | null)?.bell_due_ms;
  return Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= ROSTER_BELL_DUE_MAX_MS ? v as number : null;
}

export async function flushRosterBellLater(deps: RosterBellFlushDeps, node: string, dueMs: number): Promise<void> {
  let wait = dueMs;
  for (let round = 0; round < 2; round++) {
    await deps.sleep(wait + ROSTER_BELL_MARGIN_MS);
    const { data, error } = await deps.rpc("asn_relay_roster_bell_flush", { p_node: node });
    if (error) {
      console.error("roster bell flush failed", node, error);
      return;
    }
    for (const t of rosterBellTopics(data)) await deps.ring(t);
    const next = rosterBellDueMs(data);
    if (next === null) return;
    wait = next;
  }
  console.error("roster bell flush still pending", node);
}
