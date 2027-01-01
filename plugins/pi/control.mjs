// pi 擴充第三期：遠端控制（set_model＝切換模型、set_name＝改名（0.2 A4））的純邏輯（檔案層，不 import pi，方便 node --test）。
//
// 為什麼不用 pi 的 RPC：ASN 開的 pi 是互動視窗加這個擴充，不是 `pi --mode rpc` 程序，沒有 RPC 通道可以送指令。
// 擴充 API 有 pi.setModel(model)（回傳 Promise<boolean>），所以仿照收信，用檔案當管道：
//
// 檔案約定（與 Rust 橋 app/src-tauri/src/bridge/engines/pi.rs 一致）：
//   ~/.asn/pi-control/<sessionId>/<請求編號>.json          請求（橋寫、擴充讀）{ v:1, id, op:'set_model', provider?, model, at } 或 { v:1, id, op:'set_name', name, at }
//   ~/.asn/pi-control/<sessionId>/<請求編號>.result.json   結果（擴充寫、橋讀）{ v:1, id, ok, model?, provider?, name?, error?, at }
// 一個請求只處理一次：結果檔存在就不再處理（重開 pi 也有效）。
import fs from 'node:fs'
import path from 'node:path'
import { validRename, validSessionId } from './inbox.mjs'

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/
export const MODEL_RE = /^(?!.*(?:^|\/)\.{0,2}(?:\/|$))[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/
export const PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/
export const BUSY_OPS = ['abort']
export const OPS = ['set_model', 'set_name', 'run_command', ...BUSY_OPS]
export const COMMAND_RE = /^[A-Za-z0-9:_-]{1,64}$/
const ARGS_MAX = 2000
export const ABORT_FRESH_MS = 30_000
export const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const RESULT_SUFFIX = '.result.json'

export function parseRequest(file, id) {
  try {
    const e = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!e || e.id !== id || e.v !== 1 || !OPS.includes(e.op)) return null
    const at = Number.isFinite(e.at) ? e.at : 0
    if (e.op === 'abort') return { id, op: e.op, at }
    if (e.op === 'run_command') {
      const args = e.args ?? ''
      return typeof e.command === 'string' && COMMAND_RE.test(e.command) && typeof args === 'string' && [...args].length <= ARGS_MAX ? { id, op: e.op, command: e.command, args, at } : null
    }
    if (e.op === 'set_name') return validRename(e.name) ? { id, op: e.op, name: e.name, at } : null
    if (typeof e.model !== 'string' || !MODEL_RE.test(e.model)) return null
    if (e.provider != null && (typeof e.provider !== 'string' || !PROVIDER_RE.test(e.provider))) return null
    if (e.thinking != null && !THINKING.includes(e.thinking)) return null
    return { id, op: e.op, model: e.model, provider: e.provider ?? null, at, ...(e.thinking != null ? { thinking: e.thinking } : {}) }
  } catch {
    return null
  }
}

export function nextRequests(controlDir, sessionId, seen, limit = 3, ops = OPS) {
  if (!validSessionId(sessionId)) return []
  const dir = path.join(controlDir, sessionId)
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const out = []
  for (const n of names) {
    if (!n.endsWith('.json') || n.endsWith(RESULT_SUFFIX)) continue
    const id = n.slice(0, -5)
    if (!ID_RE.test(id) || seen.has(id)) continue
    if (fs.existsSync(path.join(dir, `${id}${RESULT_SUFFIX}`))) continue
    const e = parseRequest(path.join(dir, n), id)
    if (e && ops.includes(e.op)) out.push(e)
  }
  out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  const batch = out.slice(0, limit)
  for (const e of batch) seen.add(e.id)
  return batch
}

/** 寫結果（原子寫入：先寫暫存檔再改名，橋不會讀到半份） */
export function writeResult(controlDir, sessionId, id, result, now = Date.now()) {
  if (!validSessionId(sessionId) || !ID_RE.test(id)) return false
  const dir = path.join(controlDir, sessionId)
  const rec = { v: 1, id, ok: result?.ok === true, at: now }
  if (result?.model) rec.model = String(result.model).slice(0, 100)
  if (result?.provider) rec.provider = String(result.provider).slice(0, 50)
  for (const k of ['thinking', 'thinkingError']) if (result?.[k]) rec[k] = String(result[k]).slice(0, 40)
  if (result?.did) rec.did = String(result.did).slice(0, 20)
  if (result?.name) rec.name = String(result.name).slice(0, 40)
  if (result?.error) rec.error = String(result.error).slice(0, 40)
  if (Array.isArray(result?.providers)) rec.providers = result.providers.slice(0, 20).map(p => String(p).slice(0, 50))
  try {
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, `${id}${RESULT_SUFFIX}`)
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(rec))
    fs.renameSync(tmp, target)
    return true
  } catch {
    return false
  }
}

/**
 * 在模型清單裡挑出要切換的那一個。
 * available＝已設定金鑰、現在能用的模型；all＝pi 認得的全部模型（用來分辨「沒有這個模型」和「有但沒金鑰」）。
 * 給了 provider 就精確比對；沒給就用模型代號找，剛好一個才算數，多個提供者都有就回 ambiguous（附提供者清單）。
 * 回 { model } 或 { error: 'not_found' | 'no_api_key' | 'ambiguous', providers? }
 */
export function pickModel({ available = [], all = [] }, provider, modelId) {
  const same = m => m && m.id === modelId && (!provider || m.provider === provider)
  const usable = available.filter(same)
  if (usable.length === 1) return { model: usable[0] }
  if (usable.length > 1) return { error: 'ambiguous', providers: [...new Set(usable.map(m => m.provider))] }
  if (all.some(same)) return { error: 'no_api_key' }
  return { error: 'not_found' }
}

export async function switchModel(pi, lists, { provider, model, thinking }) {
  const picked = pickModel(lists, provider, model)
  if (picked.error) return { ok: false, error: picked.error, providers: picked.providers }
  if (!(await pi.setModel(picked.model))) return { ok: false, error: 'no_api_key' }
  const done = { ok: true, model: picked.model.id, provider: picked.model.provider }
  if (thinking == null) return done
  try {
    pi.setThinkingLevel(thinking)
    return { ...done, thinking: pi.getThinkingLevel() }
  } catch {
    return { ...done, thinkingError: 'failed' }
  }
}

export const COMPACT_LOOK_MS = 1_500

export async function runCommand({ command, args }, { commands, compact, send }) {
  if (command === 'compact') {
    let timer
    const failed = new Promise(resolve => compact(args, resolve)).then(why => (why ? { ok: false, error: 'not_compacted' } : { ok: true, did: 'compacting' }))
    const going = new Promise(resolve => { timer = setTimeout(resolve, COMPACT_LOOK_MS, { ok: true, did: 'compacting' }) })
    return Promise.race([failed, going]).finally(() => clearTimeout(timer))
  }
  const installed = new Set(commands().map(({ name: slash }) => slash))
  if (!installed.has(command)) return { ok: false, error: 'terminal_only' }
  send(args ? `/${command} ${args}` : `/${command}`)
  return { ok: true, did: 'sent' }
}

export function pruneControl(controlDir, sessionId, now, maxAgeMs) {
  if (!validSessionId(sessionId)) return
  const dir = path.join(controlDir, sessionId)
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {}
  for (const n of names) {
    try {
      const f = path.join(dir, n)
      if (now - fs.statSync(f).mtimeMs > maxAgeMs) fs.unlinkSync(f)
    } catch {}
  }
}
