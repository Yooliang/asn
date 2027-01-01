import crypto from 'node:crypto'
import fs from 'node:fs'

const ROOT = new URL('../../../', import.meta.url)
export const TIPS = JSON.parse(fs.readFileSync(new URL('shared/mail-tips.json', ROOT), 'utf8'))

export const stampOf = catalog => crypto.createHash('sha256').update(JSON.stringify(catalog)).digest('hex').slice(0, 16)

const two = n => String(n).padStart(2, '0')
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => String(values[k]))
export function taipei(at) {
  const d = new Date(Date.parse(at) + 8 * 3_600_000)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
}

const cleanName = n => String(n ?? '').replace(/[\s\p{C}]+/gu, ' ').replace(/[「」『』[\]【】]/g, '').trim().slice(0, 60)

function statusLine(s, S) {
  const who = s.who === 'from' ? fill(S.from, { name: cleanName(s.name) }) : S.self
  const q = s.quota ?? {}
  const key = q.state === 'exhausted' && !q.resets_at ? 'exhausted_no_reset' : q.state
  const quota = fill(S.quota[key] ?? S.quota.unknown, { resets: q.resets_at ? taipei(q.resets_at) : '' })
  const state = S.state[s.state]
  return fill(state ? S.line_with_state : S.line, { who, quota, state })
}

export function tipsText(tips, { catalog = TIPS, vendor = tips?.vendor } = {}) {
  if (!tips || tips.v !== catalog.v) return ''
  const { changing, foot } = catalog
  const { fixed } = [catalog, TIPS].find(c => c.fixed.vendors[vendor]) ?? catalog
  const key = fixed.vendors[vendor] ? vendor : 'auto'
  const changed = [
    ...(tips.acts ?? []).filter(a => changing.acts[a]).map(a => changing.acts[a]),
    ...(tips.status ?? []).map(s => statusLine(s, changing.status)),
    ...(tips.now ? [fill(changing.status.late, { at: taipei(tips.now.at) }), ...tips.now.status.map(s => statusLine(s, changing.status))] : []),
  ]
  return [
    `${fixed.head} ${fill(fixed.about, { v: tips.v })}`,
    ...fixed.common.filter(c => !(c.skip ?? []).includes(key)).map(c => c.text),
    ...fixed.vendors[key],
    ...(changed.length ? [`${changing.head} ${fill(changing.about, { at: taipei(tips.at) })}`, ...changed] : []),
    foot,
  ].join('\n')
}
