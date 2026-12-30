export const SLASH_TEXT = Object.freeze({
  pick: '選擇指令',
  models: '可以切換的模型',
  loading: '正在讀取…',
  failed: '讀不到指令清單，可以直接打完送出',
  retry: '重試',
})
export const SLASH_GROUPS = Object.freeze([['builtin', '內建'], ['user', '我自己的'], ['plugin', '外掛'], ['mcp', 'MCP'], ['other', '其他']])
export const SLASH_WAIT_MS = 300

const NAME = /^[A-Za-z0-9:_-]{0,64}$/
const BAD = /[\p{Cc}\u2028\u2029]/u
const SPACE = /\p{White_Space}/u
const groupOf = source => { const i = SLASH_GROUPS.findIndex(([key]) => key === source); return i < 0 ? SLASH_GROUPS.length - 1 : i }

export function slashQuery(text, caret) {
  const t = String(text ?? ''), at = t.search(/\P{White_Space}/u)
  if (at < 0 || t[at] !== '/' || BAD.test(t.slice(at).replace(/\p{White_Space}+$/u, ''))) return null
  const c = Number.isInteger(caret) ? Math.min(Math.max(caret, 0), t.length) : t.length
  const gap = t.slice(at).search(SPACE), end = gap < 0 ? t.length : at + gap
  const typed = t.slice(at + 1, end)
  if (!NAME.test(typed) || c <= at) return null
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
  return rows.map(({ by, group, ...o }, i) => ({ ...o, head: !word && rows[i - 1]?.group !== group ? SLASH_GROUPS[group][1] : '' }))
}

export function applySlash(text, q, value) {
  const t = String(text ?? ''), rest = t.slice(q.end), put = q.kind === 'model' ? value : `/${value}`
  const gap = q.kind === 'model' || SPACE.test(rest.charAt(0)) ? '' : ' '
  return { text: t.slice(0, q.start) + put + gap + rest, caret: q.start + put.length + (q.kind === 'model' ? 0 : 1) }
}

export const slashDone = (text, q, value) => String(text ?? '').trim() === (q.kind === 'model' ? `/model ${value}` : `/${value}`)
