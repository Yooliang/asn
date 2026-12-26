import { KIND_BADGE, isAiMember, safeLabel } from '../rooms/groups.mjs'
import { normalizeSearchQuery } from './search.mjs'
import { esc } from './text.mjs'

export const MENTION_MAX_QUERY = 20
// 選單不截人數：全部列出、自己捲動；列太多時用這句提示還能往下滑（畫面上只在還沒滑到底時顯示）
export const MENTION_MORE_HINT = '還有更多，往下滑'

// 可以被點名的成員（只給畫面用的 { label, kind }）：自己（本人）不用點；沒有名字的略過；同名只留一個（後台也只認得第一個）
export function mentionTargets(members) {
  const seen = new Set(), out = []
  for (const m of Array.isArray(members) ? members : []) {
    if (!m) continue
    const kind = isAiMember(m) ? 'ai' : 'human'
    if (kind === 'human' && m.mine === true) continue
    const label = memberMentionLabel(m)
    if (!label || /\s{2,}|[@\n]/.test(label) || seen.has(label)) continue
    seen.add(label); out.push({ label, kind })
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'human' ? -1 : 1))
}

const NOT_BEFORE = /[A-Za-z0-9._%+\-/@＠]/
export function mentionQuery(text, caret) {
  const t = String(text ?? '')
  const c = Number.isInteger(caret) ? Math.min(Math.max(caret, 0), t.length) : t.length
  const at = c > 0 ? Math.max(t.lastIndexOf('@', c - 1), t.lastIndexOf('＠', c - 1)) : -1
  if (at < 0 || (at > 0 && NOT_BEFORE.test(t[at - 1]))) return null
  const q = t.slice(at + 1, c)
  if (/\s/.test(q) || [...q].length > MENTION_MAX_QUERY) return null
  return { start: at, query: q }
}

export function mentionOptions(targets, query) {
  const q = normalizeSearchQuery(query)
  const starts = t => Number(normalizeSearchQuery(t.label).startsWith(q))
  const list = (Array.isArray(targets) ? targets : []).filter(t => !q || normalizeSearchQuery(t.label).includes(q))
  list.sort((a, b) => starts(b) - starts(a))
  return list.map(t => ({ ...t, badge: KIND_BADGE[t.kind] ?? '' }))
}

// 選好一位：把「@打到一半的字」換成「@完整名字 」，游標落在空白之後
export function applyMention(text, q, label) {
  const t = String(text ?? '')
  const end = q.start + 1 + q.query.length
  const next = t.slice(end)
  const ins = `@${label}`
  const gap = /^\s/.test(next) ? '' : ' '
  return { text: t.slice(0, q.start) + ins + gap + next, caret: q.start + ins.length + 1 }
}

// ---- 顯示：把已轉成安全 HTML 的內文裡的 @名字 包成小標記 ----
const BOUNDARY = '(?![-_])(?=$|[\\s\\p{P}\\p{S}])'
// 內文是 renderMarkdown 的輸出（已跳脫、已淨化）；只動標籤之間的文字，程式碼與連結裡不動。labels 是成員完整標示
export function markMentions(html, labels) {
  const names = [...new Set((Array.isArray(labels) ? labels : []).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!names.length || !String(html).includes('@')) return String(html)
  const alt = names.map(n => esc(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const re = new RegExp(`@(${alt})${BOUNDARY}`, 'giu')
  let skip = 0
  return String(html).split(/(<[^>]+>)/).map(seg => {
    if (seg.startsWith('<')) {
      if (/^<(code|pre|a)[\s>]/i.test(seg)) skip++
      else if (/^<\/(code|pre|a)>/i.test(seg)) skip = Math.max(0, skip - 1)
      return seg
    }
    return skip ? seg : seg.replace(re, (all, name) => `<span class="mention">@${name}</span>`)
  }).join('')
}

export function mentionNames(members) {
  const list = (Array.isArray(members) ? members : []).filter(Boolean)
  const short = list.map(m => m.name)
  const alone = short.filter(n => short.indexOf(n) === short.lastIndexOf(n))
  const names = [...list.flatMap(m => [m.display_label, m.label]), ...alone].map(safeLabel)
  return [...new Set(names)].filter(n => n && !/\s{2,}|[@\n]/.test(n))
}

export const memberMentionLabel = m => safeLabel(m?.display_label || m?.label || m?.name)

export function mentionedIn(text, labels) {
  const t = String(text ?? '')
  if (!t.includes('@')) return []
  return (Array.isArray(labels) ? labels : []).filter(n => typeof n === 'string' && n && new RegExp(`@${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${BOUNDARY}`, 'iu').test(t))
}
