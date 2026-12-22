export const ASK_CARDS_DEFAULT = 10;
export const EXEC_CARDS_DEFAULT = 3;
export const CARDS_MAX = 99;

export function withCardDefaults<T extends object>(row: T, ask: string, exec: string): T {
  if (!row || typeof row !== "object") return row;
  const r = row as Record<string, unknown>;
  if (!(ask in r) && !(exec in r)) return row;
  return { ...row, [ask]: r[ask] ?? ASK_CARDS_DEFAULT, [exec]: r[exec] ?? EXEC_CARDS_DEFAULT };
}
