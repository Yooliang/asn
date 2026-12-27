import { KIND_BADGE, givenLabel, isAiMember, safeLabel, shownLabel } from '../rooms/groups.mjs'
import { mentionRe } from './mention-match.mjs'
import { normalizeSearchQuery } from './search.mjs'
import { esc } from './text.mjs'

export const MENTION_MAX_QUERY = 20
export const MENTION_MORE_HINT = '還有更多，往下滑'

export function mentionTargets(members) {
  const seen = new Set(), out = []
  const list = Array.isArray(members) ? members : []
  const isKeyOfOther = (label, m) => list.some(o => o && o !== m && String(o.key ?? '').toLowerCase() === label.toLowerCase())
  for (const m of list) {
    if (!m) continue
    const kind = isAiMember(m) ? 'ai' : 'human'
    if (kind === 'human' && m.mine === true) continue
    const label = memberMentionLabel(m)
    if (!label || label.includes('\n') || seen.has(label) || isKeyOfOther(label, m)) continue
    seen.add(label); out.push({ label, kind })
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'human' ? -1 : 1))
}

const NOT_BEFORE = /[A-Za-z0-9._%+\-/@＠]/
export const LINK_BEFORE = /(?:https?:\/\/|www\.)[^\s<>")\]\u3000-\u303f\uff00-\uffef]*$/
const insideName = (t, at, c, targets) => {
  const names = (Array.isArray(targets) ? targets : []).map(x => x.label.toLowerCase()).filter(n => /[@＠]/.test(n))
  for (let p = at - 1; names.length && p >= 0; p--) {
    if (t[p] !== '@' && t[p] !== '＠') continue
    const typed = t.slice(p + 1, c).toLowerCase()
    if (names.some(n => n.startsWith(typed))) return p
  }
  return at
}
const insideDone = (rest, typed, targets) => (Array.isArray(targets) ? targets : []).some(({ label }) => label.length > typed && rest.toLowerCase().startsWith(label.toLowerCase()) && /^(?:$|[\s，。、！？,.!?：:])/.test(rest.slice(label.length)))
export function mentionQuery(text, caret, targets = []) {
  const t = String(text ?? '')
  const c = Number.isInteger(caret) ? Math.min(Math.max(caret, 0), t.length) : t.length
  const last = c > 0 ? Math.max(t.lastIndexOf('@', c - 1), t.lastIndexOf('＠', c - 1)) : -1
  const at = insideName(t, last, c, targets)
  if (at < 0 || (at > 0 && (NOT_BEFORE.test(t[at - 1]) || LINK_BEFORE.test(t.slice(Math.max(0, at - 300), at))))) return null
  const q = t.slice(at + 1, c)
  if (/\s/.test(q) || [...q].length > MENTION_MAX_QUERY || insideDone(t.slice(at + 1), q.length, targets)) return null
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

export function mentionMarks(members) {
  const all = (Array.isArray(members) ? members : []).filter(Boolean)
  const rows = all.map(m => ({ ai: isAiMember(m), name: shownLabel(m.display_label, m.name), shown: [memberMentionLabel(m), shownLabel(m.display_label, m.label)] }))
  const words = rows.map(r => r.name)
  const alone = word => words.indexOf(word) === words.lastIndexOf(word)
  const uniq = list => [...new Set(list.filter(Boolean))]
  return { labels: uniq(rows.flatMap(r => [...r.shown, alone(r.name) && r.name])), aiNames: uniq(rows.filter(r => r.ai).map(r => r.name)) }
}

export function markMentions(html, labels, aiNames) {
  const escAll = list => (Array.isArray(list) ? list : []).map(n => esc(n ?? ''))
  const re = mentionRe(escAll(labels), escAll(aiNames))
  if (!re || !/[@＠]/.test(String(html))) return String(html)
  let skip = 0
  return String(html).split(/(<[^>]+>)/).map(seg => {
    if (seg.startsWith('<')) {
      if (/^<(code|pre|a)[\s>]/i.test(seg)) skip++
      else if (/^<\/(code|pre|a)>/i.test(seg)) skip = Math.max(0, skip - 1)
      return seg
    }
    return skip ? seg : seg.replace(re, all => `<span class="mention">${all}</span>`)
  }).join('')
}

export const memberMentionLabel = m => givenLabel(m?.display_label) || safeLabel(m?.label || m?.name)
