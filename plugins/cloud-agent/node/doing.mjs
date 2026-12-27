import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { cfg, ensureDir, writeAtomic } from './lib.mjs'

export const STALL_MS = 10 * 60_000
const FORGET_MS = 6 * 3_600_000
const INTERRUPTED = '[Request interrupted by user'
const folderOf = who => { const safe = encodeURIComponent(who); return safe.length <= 200 ? safe : crypto.createHash('sha256').update(who).digest('hex') }
const homeOf = who => path.join(cfg.home, 'doing', folderOf(who))
const fileOf = (who, kind) => path.join(homeOf(who), `${kind}.json`)
const agentFile = (who, id) => fileOf(who, `agent-${encodeURIComponent(id)}`)

const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
const drop = file => fs.rmSync(file, { force: true })
const names = dir => { try { return fs.readdirSync(dir) } catch { return [] } }
const movedAt = file => { try { return fs.statSync(file).mtimeMs } catch { return 0 } }
function put(file, data) { ensureDir(path.dirname(file)); writeAtomic(file, JSON.stringify(data)) }

const agentsDir = transcript => path.join(String(transcript).replace(/\.jsonl$/, ''), 'subagents')

export function startTurn(who, { transcript, prompt }, now = Date.now()) { put(fileOf(who, 'turn'), { transcript, prompt, at: now }) }
export function endTurn(who, { prompt, background } = {}) {
  const turn = read(fileOf(who, 'turn'))
  if (!prompt || !turn?.prompt || turn.prompt === prompt) drop(fileOf(who, 'turn'))
  if (!Array.isArray(background)) return
  const alive = new Set(background.map(task => agentFile(who, String(task?.id ?? ''))))
  for (const file of names(homeOf(who)).filter(n => n.startsWith('agent-')).map(n => path.join(homeOf(who), n))) if (!alive.has(file)) drop(file)
}
export function startAgent(who, { id, kind, transcript }, now = Date.now()) { put(agentFile(who, id), { id, kind, transcript, at: now }) }
export const endAgent = (who, id) => drop(agentFile(who, id))
export const askingStart = (who, now = Date.now()) => { const id = crypto.randomUUID(); put(fileOf(who, `ask-${id}`), { at: now }); return id }
export const askingEnd = (who, id) => drop(fileOf(who, `ask-${id}`))
const ASK_MS = 11 * 60_000
export const isAsking = (who, now = Date.now()) => names(homeOf(who)).some(n => n.startsWith('ask-') && now - (read(path.join(homeOf(who), n))?.at ?? 0) < ASK_MS)
export function moveDoing(from, to) { if (fs.existsSync(homeOf(from))) { fs.rmSync(homeOf(to), { recursive: true, force: true }); fs.renameSync(homeOf(from), homeOf(to)) } }

export function agentsOf(who, now = Date.now()) {
  return names(homeOf(who)).filter(n => n.startsWith('agent-')).flatMap(n => read(path.join(homeOf(who), n)) ?? [])
    .filter(a => now - Math.max(a.at, movedAt(path.join(agentsDir(a.transcript), `agent-${a.id}.jsonl`))) < FORGET_MS)
    .sort((a, b) => a.at - b.at)
    .map(a => ({ id: a.id, kind: a.kind ?? '', description: String(read(path.join(agentsDir(a.transcript), `agent-${a.id}.meta.json`))?.description ?? '').slice(0, 120), started_at: a.at }))
}

function interrupted(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size, tail = Buffer.alloc(Math.min(size, 8192))
    fs.readSync(fd, tail, 0, tail.length, size - tail.length)
    const said = tail.toString('utf8').trim().split('\n').findLast(line => /"type":"(user|assistant)"/.test(line))
    const { type, message } = JSON.parse(said ?? '{}'), content = message?.content
    return type === 'user' && [content].flat().some(c => String(c?.text ?? c ?? '').startsWith(INTERRUPTED))
  } catch { return false }
  finally { if (fd !== undefined) fs.closeSync(fd) }
}

export function turnOf(who, now = Date.now()) {
  const turn = read(fileOf(who, 'turn'))
  if (!turn) return null
  const dir = agentsDir(turn.transcript)
  const moved = Math.floor(Math.max(turn.at, movedAt(turn.transcript), ...names(dir).map(n => movedAt(path.join(dir, n)))))
  if (now - moved > FORGET_MS || interrupted(turn.transcript)) return null
  return { since: turn.at, moved }
}
