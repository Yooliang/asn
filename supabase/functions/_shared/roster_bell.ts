import { rosterBellTopics } from "./roster.ts";

export const ROSTER_BELL_DUE_MAX_MS = 60000;
export const ROSTER_BELL_MARGIN_MS = 300;

export type RosterBellFlushDeps = {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  ring: (topic: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
};

export type RosterBellScheduleDeps = RosterBellFlushDeps & { background: (p: Promise<unknown>) => void };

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
    const refused = (data as { error?: unknown } | null)?.error;
    if (refused) {
      console.error("roster bell flush refused", node, refused);
      return;
    }
    for (const t of rosterBellTopics(data)) await deps.ring(t);
    const next = rosterBellDueMs(data);
    if (next === null) return;
    wait = next;
  }
  console.error("roster bell flush still pending", node);
}

export function scheduleRosterBellFlush(deps: RosterBellScheduleDeps, node: string, data: unknown): boolean {
  const due = rosterBellDueMs(data);
  if (due === null) return false;
  deps.background(flushRosterBellLater(deps, node, due).catch((e) => console.error("roster bell flush error", node, String(e))));
  return true;
}

export async function reportPresenceReady(rpc: RosterBellFlushDeps["rpc"], node: string, report: { status: string; presence_ready?: boolean }): Promise<void> {
  if (report.presence_ready === undefined) return;
  const ready = report.presence_ready && report.status !== "offline";
  const { data, error } = await rpc("asn_relay_set_presence_ready", { p_node: node, p_ready: ready });
  const refused = (data as { error?: unknown } | null)?.error;
  if (error || refused) console.warn("set_presence_ready", node, error ?? refused);
}

export async function ringRosterOf(deps: RosterBellScheduleDeps, node: string, data: unknown): Promise<void> {
  try {
    for (const t of rosterBellTopics(data)) await deps.ring(t);
    scheduleRosterBellFlush(deps, node, data);
  } catch (e) {
    console.error("roster bell ring error", node, String(e));
  }
}

export async function askRosterRing(deps: RosterBellScheduleDeps, node: string, structural = true): Promise<void> {
  try {
    const { data, error } = await deps.rpc("asn_relay_roster_ring", { p_node: node, p_structural: structural });
    if (error) {
      console.error("roster ring failed", node, error);
      return;
    }
    const refused = (data as { error?: unknown } | null)?.error;
    if (refused) {
      console.error("roster ring refused", node, refused);
      return;
    }
    await ringRosterOf(deps, node, data);
  } catch (e) {
    console.error("roster ring error", node, String(e));
  }
}
