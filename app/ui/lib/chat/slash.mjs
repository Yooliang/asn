import { t } from '../i18n/t.mjs'

export const SLASH_TEXT = Object.freeze({
  get pick() { return t('slash.pick') },
  get models() { return t('slash.models') },
  get loading() { return t('slash.loading') },
  get failed() { return t('slash.failed') },
  get retry() { return t('slash.retry') },
})
export const SLASH_GROUPS = Object.freeze([
  ['builtin', () => t('slash.group_builtin')], ['user', () => t('slash.group_mine')], ['plugin', () => t('slash.group_plugin')], ['mcp', () => 'MCP'], ['other', () => t('slash.group_rest')],
])
export const SLASH_WAIT_MS = 300

const NAME = /^[A-Za-z0-9:_-]{0,64}$/
const BAD = /[\p{Cc}\u2028\u2029]/u
const SPACE = /\p{White_Space}/u
const groupOf = source => { const i = SLASH_GROUPS.findIndex(([key]) => key === source); return i < 0 ? SLASH_GROUPS.length - 1 : i }

function slashAt(text) {
  const t = String(text ?? ''), at = t.search(/\P{White_Space}/u)
  if (at < 0 || t[at] !== '/' || BAD.test(t.slice(at).replace(/\p{White_Space}+$/u, ''))) return null
  const gap = t.slice(at).search(SPACE), end = gap < 0 ? t.length : at + gap
  const typed = t.slice(at + 1, end)
  return NAME.test(typed) ? { t, at, end, typed } : null
}

export const slashCommandOf = text => slashAt(text)?.typed ?? ''

export function slashQuery(text, caret) {
  const found = slashAt(text)
  if (!found) return null
  const { t, at, end, typed } = found
  const c = Number.isInteger(caret) ? Math.min(Math.max(caret, 0), t.length) : t.length
  if (c <= at) return null
  if (c <= end) return { kind: 'command', start: at, end, query: t.slice(at + 1, c) }
  if (typed !== 'model') return null
  const rest = t.slice(end + 1), stop = rest.search(SPACE)
  const last = stop < 0 ? t.length : end + 1 + stop
  return c > last ? null : { kind: 'model', start: end + 1, end: last, query: t.slice(end + 1, c) }
}

const rank = (name, q) => (name.startsWith(q) || name.slice(name.lastIndexOf(':') + 1).startsWith(q) ? 0 : 1)

export function slashOptions(list, q) {
  if (!q || !list) return []
  const word = q.query.toLowerCase()
  if (q.kind === 'model') {
    if (!list.commands?.map(c => c.name).includes('model')) return []
    return (list.models ?? []).filter(m => m.toLowerCase().includes(word))
      .map((m, i) => ({ id: m, label: m, value: m, by: [rank(m.toLowerCase(), word), i] })).sort((a, b) => a.by[0] - b.by[0] || a.by[1] - b.by[1])
      .map(({ by, ...o }, i) => ({ ...o, head: i === 0 ? SLASH_TEXT.models : '' }))
  }
  const rows = (list.commands ?? []).filter(c => c.name.toLowerCase().includes(word))
    .map((c, i) => ({ id: `/${c.name}`, label: `/${c.name}`, value: c.name, desc: c.description ?? '', group: groupOf(c.source), by: [word ? rank(c.name.toLowerCase(), word) : 0, i] }))
    .sort((a, b) => a.by[0] - b.by[0] || a.group - b.group || a.by[1] - b.by[1])
  return rows.map(({ by, group, ...o }, i) => ({ ...o, head: !word && rows[i - 1]?.group !== group ? SLASH_GROUPS[group][1]() : '' }))
}

export function applySlash(text, q, value) {
  const t = String(text ?? ''), rest = t.slice(q.end), put = q.kind === 'model' ? value : `/${value}`
  const gap = q.kind === 'model' || SPACE.test(rest.charAt(0)) ? '' : ' '
  return { text: t.slice(0, q.start) + put + gap + rest, caret: q.start + put.length + (q.kind === 'model' ? 0 : 1) }
}

export const slashDone = (text, q, value) => String(text ?? '').trim() === (q.kind === 'model' ? `/model ${value}` : `/${value}`)
