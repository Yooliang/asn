import { isModelId } from './modelid'
import { maskSecrets, within, type Io } from './status'

export type Source = 'builtin' | 'plugin' | 'user' | 'mcp' | 'other'
export type CommandRow = { name: string; description: string; source: Source }
export type CommandsDoc = { v: 1; sessionId: string; at: number; plugin: string; hash: string; commands: CommandRow[]; models: string[]; dropped: number }
export type CommandsIo = Io & { commands: () => unknown; config: () => unknown; sleep: (ms: number) => Promise<unknown> }

export const MAX_COMMANDS = 500
export const MAX_MODELS = 50
export const MAX_BYTES = 65_536
export const DESC_STEPS = [80, 40, 0] as const
export const LIST_MS = 3000

const NAME_RE = /^[A-Za-z0-9:_-]{1,64}$/
const SOURCES: readonly Source[] = ['builtin', 'plugin', 'user', 'mcp']

const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text)
const oneLine = (v: unknown): string => (typeof v === 'string' ? maskSecrets(v.replace(/[\s\p{Cc}]+/gu, ' ').trim()) : '')

function clip(text: string, max: number): string {
  if (max === 0) return ''
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text
}

export function commandRows(list: readonly unknown[]): { rows: CommandRow[]; dropped: number } {
  const rows: CommandRow[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const o = objOf(item)
    const name = typeof o.name === 'string' ? o.name : ''
    if (rows.length >= MAX_COMMANDS || !NAME_RE.test(name) || seen.has(name)) continue
    seen.add(name)
    rows.push({ name, description: oneLine(o.description), source: SOURCES.find(s => s === o.source) ?? 'other' })
  }
  return { rows, dropped: list.length - rows.length }
}

export function modelNames(config: unknown): string[] {
  const row = Array.isArray(config) ? config.map(objOf).find(r => r.key === 'model') : undefined
  const options = Array.isArray(row?.options) ? row.options : []
  const names = options.map(o => (typeof o === 'string' ? o : objOf(o).value)).filter(isModelId)
  return [...new Set(names)].slice(0, MAX_MODELS)
}

export function contentHash(commands: readonly CommandRow[], models: readonly string[]): string {
  let h = 0xcbf29ce484222325n
  for (const b of bytesOf(JSON.stringify([commands, models]))) h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100000001b3n)
  return h.toString(16).padStart(16, '0')
}

export function commandsPath(home: string, sessionId: string): string {
  return `${home.replace(/[\\/]+$/, '')}/.asn/commands/${sessionId}.json`
}

export function buildCommands(p: { sessionId: string; version: string }, list: readonly unknown[], models: string[], now: number): { doc: CommandsDoc; text: string } {
  const { rows, dropped } = commandRows(list)
  const make = (max: number) => {
    const commands = rows.map(r => ({ ...r, description: clip(r.description, max) }))
    const doc: CommandsDoc = { v: 1, sessionId: p.sessionId, at: now, plugin: `asn@${p.version || 'unknown'}`, hash: contentHash(commands, models), commands, models, dropped }
    return { doc, text: JSON.stringify(doc) }
  }
  const fits = DESC_STEPS.map(max => () => make(max))
  let made = fits[0]()
  for (const next of fits.slice(1)) {
    if (bytesOf(made.text).length <= MAX_BYTES) break
    made = next()
  }
  return made
}

export function createCommands(clock: () => number = Date.now) {
  let chain: Promise<unknown> = Promise.resolve()
  let version: string | undefined
  let told = { sid: '', reasons: new Set<string>() }

  const tell = (io: CommandsIo, sid: string, reason: string): void => {
    if (told.sid !== sid) told = { sid, reasons: new Set() }
    if (told.reasons.has(reason)) return
    told.reasons.add(reason)
    try {
      io.log(`asn 指令清單：${reason}`)
    } catch {}
  }
  const why = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 200)
  const listOf = async (io: CommandsIo, sid: string, what: string, read: () => unknown): Promise<readonly unknown[] | undefined> => {
    try {
      const r = await within(LIST_MS, read, io.sleep)
      if (!r) return void tell(io, sid, `讀${what}逾時`)
      if (!Array.isArray(r.value)) return void tell(io, sid, `${what}格式不對`)
      return r.value
    } catch (err) {
      return void tell(io, sid, `讀不到${what}：${why(err)}`)
    }
  }
  const onDisk = async (io: CommandsIo, path: string, sid: string): Promise<string | undefined> => {
    try {
      const o = objOf(JSON.parse(String(await io.read(path))))
      return o.v === 1 && o.sessionId === sid && typeof o.hash === 'string' ? o.hash : undefined
    } catch {
      return undefined
    }
  }

  const save = async (io: CommandsIo): Promise<void> => {
    const home = await io.home()
    if (!home) return
    const sid = await io.sid()
    const list = await listOf(io, sid, '指令', io.commands)
    if (!list) return
    const config = await listOf(io, sid, '可選模型', io.config)
    version ??= await io
      .read(`${io.root}/.claude-plugin/plugin.json`)
      .then(t => String(JSON.parse(String(t)).version ?? ''))
      .catch(() => '')
    const { doc, text } = buildCommands({ sessionId: sid, version }, list, modelNames(config), clock())
    if (doc.commands.length === 0) return tell(io, sid, '指令沒有一筆能用')
    const path = commandsPath(home, sid)
    if ((await onDisk(io, path, sid)) !== doc.hash) await io.write(path, text)
  }

  return {
    refresh(io: CommandsIo): Promise<unknown> {
      chain = chain.then(() => save(io)).catch((err: unknown) => tell(io, told.sid, `寫檔失敗：${why(err)}`))
      return chain
    },
  }
}
