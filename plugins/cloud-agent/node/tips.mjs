import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cfg, ensureDir, externalBlock, writeAtomic } from './lib.mjs'

const BUNDLED = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mail-tips.json')
const NAME_MAX = 40
const ENGINES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', agy: 'Antigravity' }
const OLD_NUDGE = '想回應的話，就回一個震動：寄一封內文只有「（你的名字 傳送了一個震動）」的信，不用另外回信。'
const OLD_CALL = '（語音通話中，請簡短口語回答）'
const ASK_MAX = 10

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
const keptFile = v => path.join(cfg.home, 'tips', `${v}.json`)
const isVersion = v => Number.isSafeInteger(v) && v > 0
const texts = rows => Array.isArray(rows) && rows.every(r => typeof r === 'string')
const usable = c => {
  const { fixed, changing, foot } = c ?? {}, S = changing?.status
  return isVersion(c?.v) && texts([foot, fixed?.head, fixed?.about, changing?.head, changing?.about, S?.from, S?.self, S?.line, S?.line_with_state, S?.late])
    && Array.isArray(fixed.common) && fixed.common.every(x => typeof x?.text === 'string') && texts(fixed.vendors?.auto) && Object.values(fixed.vendors).every(texts)
    && [changing.acts, S.quota, S.state].every(group => group && texts(Object.values(group)))
}

const bundled = () => readJson(BUNDLED)
function catalogOf(v) {
  const own = bundled()
  if (v === undefined || own?.v === v) return own
  const kept = isVersion(v) ? readJson(keptFile(v)) : null
  return usable(kept) ? kept : null
}

export const lackingOf = versions => [...new Set(versions)].filter(v => isVersion(v) && !catalogOf(v))

export const askForTips = lacking => `&tips=1${lacking.length ? `&tip_texts=${lacking.slice(0, ASK_MAX).join(',')}` : ''}`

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
  const { fixed, changing, foot } = c
  const key = Object.hasOwn(fixed.vendors, vendor ?? '') ? vendor : 'auto'
  const lines = rows => rows.map(s => statusLine(s, changing.status))
  const changed = [
    ...(tips.acts ?? []).filter(a => Object.hasOwn(changing.acts, a)).map(a => changing.acts[a]),
    ...lines(tips.status ?? []),
    ...(tips.now ? [fill(changing.status.late, { at: taipei(tips.now.at) }), ...lines(tips.now.status)] : []),
  ]
  return [
    `${fixed.head} ${fill(fixed.about, { v: tips.v })}`,
    ...fixed.common.filter(x => !(x.skip ?? []).includes(key)).map(x => x.text),
    ...fixed.vendors[key],
    ...(changed.length ? [`${changing.head} ${fill(changing.about, { at: taipei(tips.at) })}`, ...changed] : []),
    foot,
  ].join('\n')
}

function withoutTold(body, acts, v) {
  const lines = String(body ?? '').split('\n')
  const told = act => [catalogOf(v), bundled()].map(c => c?.changing?.acts?.[act]).filter(Boolean)
  if (acts.includes('nudge') && [OLD_NUDGE, ...told('nudge')].includes(lines[1]?.trim())) lines.splice(1, 1)
  if (acts.includes('call') && lines.length > 1 && [OLD_CALL, ...told('call').map(t => `（${t}）`)].includes(lines[0].trim())) lines.shift()
  return lines.join('\n')
}

const label = s => String(s ?? '').replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/[「」『』[\]【】\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '')
  .split(/\s+/).filter(Boolean).join(' ')
const short = s => [...label(s)].slice(0, NAME_MAX).join('')

export function senderLine(m) {
  const status = m.trust === 'owner' ? '擁有者身分' : '成員身分'
  if (m.room) return `寄件人：${label(m.from_display_label) || label(m.from_label) || short(m.from_agent) || '未具名'}（${status}）`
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

export function mailParts(m) {
  let tips = ''
  try { tips = tipsText(m.tips, 'cloud') } catch (e) { console.error(`這封信的 ASN 提示讀不懂，先不顯示，信照常處理（${e.message}）`) }
  return { sender_line: senderLine(m), tips_text: tips, body: tips ? withoutTold(m.body, m.tips.acts ?? [], m.tips.v) : m.body }
}

export function mailText(m) {
  const { sender_line, tips_text, body } = mailParts(m)
  return [sender_line, ...(tips_text ? [tips_text] : []), externalBlock({ ...m, body })].join('\n')
}
