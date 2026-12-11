const TEXT_MAX = 120

export type TrialFields = {
  origin?: unknown
  turnId?: unknown
  text?: unknown
  tracked?: boolean
  door?: unknown
  rowKind?: unknown
  command?: unknown
  agentId?: unknown
}

function originOf(o: unknown): Record<string, unknown> | undefined {
  if (!o || typeof o !== 'object') return undefined
  const r = o as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of ['kind', 'name', 'asUser']) if (r[k] !== undefined) out[k] = r[k]
  return out
}

export function trialLine(hook: string, at: number, f: TrialFields): string {
  const text = typeof f.text === 'string' ? [...f.text].slice(0, TEXT_MAX).join('') : undefined
  return JSON.stringify({
    hook,
    at: new Date(at).toISOString(),
    origin: originOf(f.origin),
    turnId: typeof f.turnId === 'string' ? f.turnId : undefined,
    text,
    tracked: f.tracked,
    door: typeof f.door === 'string' ? f.door : undefined,
    rowKind: typeof f.rowKind === 'string' ? f.rowKind : undefined,
    command: typeof f.command === 'string' ? f.command : undefined,
    main: f.agentId === undefined,
  })
}

export type TrialIo = {
  path: () => Promise<string | undefined>
  read: (p: string) => Promise<unknown>
  write: (p: string, t: string) => Promise<unknown>
  now: () => number
}

export function createTrial() {
  let chain: Promise<unknown> = Promise.resolve()
  const log = (io: TrialIo, hook: string, f: TrialFields): void => {
    chain = chain
      .then(async () => {
        const p = await io.path()
        if (!p) return
        const line = trialLine(hook, io.now(), f)
        const old = await io.read(p).then(t => (typeof t === 'string' ? t : ''), () => '')
        await io.write(p, `${old}${old === '' || old.endsWith('\n') ? '' : '\n'}${line}\n`)
      })
      .catch(() => undefined)
  }
  return { log, flush: () => chain }
}
