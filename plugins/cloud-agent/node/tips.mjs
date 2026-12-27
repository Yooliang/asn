import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cfg, ensureDir, externalBlock, writeAtomic } from './lib.mjs'

const BUNDLED = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mail-tips.json')
const NAME_MAX = 40
const ENGINES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', agy: 'Antigravity' }
const NUDGE_LINE = /^（(?=.{1,80} 傳送了一個震動）$)(?:[^（）]|（[^（）]*）)+ 傳送了一個震動）$/

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
const keptFile = v => path.join(cfg.home, 'tips', `${v}.json`)
const isVersion = v => Number.isSafeInteger(v) && v > 0
const texts = rows => Array.isArray(rows) && rows.every(r => typeof r === 'string')
const usable = c => isVersion(c?.v) && [c.head, c.foot, c.about, c.status?.from, c.status?.self, c.status?.line, c.status?.line_with_state, c.status?.late].every(t => typeof t === 'string')
  && Array.isArray(c.common) && c.common.every(x => typeof x?.text === 'string') && texts(c.vendors?.auto) && Object.values(c.vendors).every(texts)
  && [c.acts, c.status.quota, c.status.state].every(group => group && texts(Object.values(group)))

const bundled = () => readJson(BUNDLED)
function catalogOf(v) {
  const own = bundled()
  if (v === undefined || own?.v === v) return own
  return isVersion(v) ? readJson(keptFile(v)) : null
}

export const lackingOf = versions => [...new Set(versions)].filter(v => isVersion(v) && !catalogOf(v))

export const askForTips = lacking => `&tips=1${lacking.length ? `&tip_texts=${lacking.join(',')}` : ''}`

export function keepTexts(list) {
  if (!Array.isArray(list)) return
  for (const c of list.filter(usable)) {
    if (catalogOf(c.v)) continue
    ensureDir(path.dirname(keptFile(c.v)))
    writeAtomic(keptFile(c.v), JSON.stringify(c))
  }
}

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => String(values[k]))
const two = n => String(n).padStart(2, '0')
function taipei(at) {
  const d = new Date(Date.parse(at) + 8 * 3_600_000)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
}
const inTip = name => String(name ?? '').replace(/[\s\p{C}]+/gu, ' ').replace(/[「」『』[\]【】]/g, '').trim().slice(0, 60)

function statusLine(s, S) {
  const who = s.who === 'from' ? fill(S.from, { name: inTip(s.name) }) : S.self
  const q = s.quota ?? {}
  const key = q.state === 'exhausted' && !q.resets_at ? 'exhausted_no_reset' : q.state
  const quota = fill(S.quota[key] ?? S.quota.unknown, { resets: q.resets_at ? taipei(q.resets_at) : '' })
  const state = S.state[s.state]
  return fill(state ? S.line_with_state : S.line, { who, quota, state })
}

export function tipsText(tips, vendor = tips?.vendor) {
  const c = tips && catalogOf(tips.v)
  if (!c) return ''
  const key = Object.hasOwn(c.vendors, vendor ?? '') ? vendor : 'auto'
  return [
    `${c.head} ${fill(c.about, { v: tips.v, at: taipei(tips.at) })}`,
    ...c.common.filter(x => !(x.skip ?? []).includes(key)).map(x => x.text),
    ...c.vendors[key],
    ...(tips.acts ?? []).filter(a => Object.hasOwn(c.acts, a)).map(a => c.acts[a]),
    ...(tips.status ?? []).map(s => statusLine(s, c.status)),
    ...(tips.now ? [fill(c.status.late, { at: taipei(tips.now.at) }), ...tips.now.status.map(s => statusLine(s, c.status))] : []),
    c.foot,
  ].join('\n')
}

const callLine = c => `（${c.acts.call}）`
function ownTips(m) {
  const c = catalogOf()
  if (!c) return null
  const [first, second] = String(m.body ?? '').split('\n').map(l => l.trim())
  const seen = { nudge: NUDGE_LINE.test(first) && second === c.acts.nudge, voice: m.voice === true, call: first === callLine(c), group: Boolean(m.room) }
  return { v: c.v, at: m.received_at ?? m.created_at, vendor: 'cloud', acts: Object.keys(seen).filter(k => seen[k]), status: [] }
}

function withoutTold(body, acts, v) {
  const lines = String(body ?? '').split('\n'), known = [catalogOf(v), bundled()].filter(Boolean)
  if (acts.includes('call') && known.some(c => lines[0]?.trim() === callLine(c))) lines.shift()
  if (acts.includes('nudge') && known.some(c => lines[1]?.trim() === c.acts.nudge)) lines.splice(1, 1)
  return lines.join('\n')
}

const label = s => String(s ?? '').replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/[「」『』[\]【】\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '')
  .split(/\s+/).filter(Boolean).join(' ')
const short = s => [...label(s)].slice(0, NAME_MAX).join('')

export function senderLine(m) {
  const status = m.trust === 'owner' ? '擁有者身分' : '成員身分'
  if (m.room) return `寄件人：${label(m.from_label) || short(m.from_agent) || '未具名'}（${status}）`
  const agent = short(m.from_agent), display = short(m.sender_display)
  const device = short(m.sender_device) === short(m.from_node) ? '' : short(m.sender_device)
  if (m.trust === 'owner' && display) return `寄件人：${display}（本人，帳號簽章已驗證${device ? `，從「${device}」寄出` : ''}）`
  if (String(m.kind ?? '').startsWith('notice:') || (m.from_owner !== false && /^(asn通知|.*收發室)$/i.test(agent.replace(/\s/g, '')))) return `寄件人：收發室通知（${status}）`
  const name = agent || '未具名視窗'
  if (m.sender_engine === 'cloud') return `寄件人：${name}（雲端代理，${status}）`
  const engine = Object.hasOwn(ENGINES, m.sender_engine ?? '') ? ENGINES[m.sender_engine] : short(m.sender_engine)
  const where = `${device ? `「${device}」上的` : ''}${device && engine ? ' ' : ''}${engine ? `${engine} ` : ''}${device || engine ? '視窗' : ''}`
  return `寄件人：${name}（${where ? `${where}，` : ''}${status}）`
}

export function mailParts(m, { fresh = true } = {}) {
  const given = m.tips ?? (fresh ? ownTips(m) : null)
  let tips = ''
  try { tips = tipsText(given) } catch (e) { console.error(`這封信的 ASN 提示讀不懂，先不顯示，信照常處理（${e.message}）`) }
  return { sender_line: senderLine(m), tips_text: tips, body: tips ? withoutTold(m.body, given.acts ?? [], given.v) : m.body }
}

export function mailText(m, how) {
  const { sender_line, tips_text, body } = mailParts(m, how)
  return [sender_line, ...(tips_text ? [tips_text] : []), externalBlock({ ...m, body })].join('\n')
}
