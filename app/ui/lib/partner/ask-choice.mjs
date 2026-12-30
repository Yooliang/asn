import { LABEL_HIDDEN_MARKS } from './partner-name.mjs'

const BLOCK_RE = /(?:^|\n)[ \t]*\[ASN_ASK\][ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\[ASN_ASK_END\]\s*$/
const MARK_RE = /\[ASN_ASK(?:_END)?\]/
const OPTION_RE = /^(\d)(?:[.)、．）]|[ \t]*[:：])[ \t]*(\S.*)$/
const CHOICE_MAX = 4
const LABEL_MAX = 80

const seen = text => text.replace(LABEL_HIDDEN_MARKS, '').trim() !== ''

const optionsOf = lines => {
  const first = lines.findIndex(l => OPTION_RE.test(l))
  const rows = first > 0 ? lines.slice(first).map(l => OPTION_RE.exec(l)) : []
  const fits = rows.length > 1 && rows.length <= CHOICE_MAX && rows.every((r, i) => Number(r?.[1]) === i + 1 && seen(r[2]) && [...r[2]].length <= LABEL_MAX)
  return fits && lines.slice(0, first).some(seen) ? { question: lines.slice(0, first), labels: rows.map(r => r[2].trim()) } : null
}

export function splitChoice(raw) {
  const text = String(raw ?? '')
  const m = BLOCK_RE.exec(text)
  const lead = m ? text.slice(0, m.index).trimEnd() : ''
  const got = m && !MARK_RE.test(m[1]) ? optionsOf(m[1].split(/\r?\n/).map(l => l.trim()).filter(Boolean)) : null
  if (!got) return null
  const asked = [lead, got.question.join('\n')].filter(Boolean).join('\n\n')
  return { asked, labels: got.labels, full: `${asked}\n\n${got.labels.map((l, i) => `${i + 1}. ${l}`).join('\n')}` }
}

export const choicePlain = text => splitChoice(text)?.full ?? text
