import fs from 'node:fs'
import path from 'node:path'
import { repoRoot, isMainScript } from '../../../build/lib/root.mjs'
import { STRIP, commentLines } from '../../../ci/comment-lines.mjs'

export const PARTS = [
  { file: 'node/lib.mjs', lang: 'js', kind: 'js', first: '// lib.mjs' },
  { file: 'node/claim.mjs', lang: 'js', kind: 'js', first: '// claim.mjs' },
  { file: 'node/recv.mjs', lang: 'js', kind: 'js', first: '// recv.mjs' },
  { file: 'node/send.mjs', lang: 'js', kind: 'js', first: '// send.mjs' },
  { file: 'node/inbox.mjs', lang: 'js', kind: 'js', first: '// inbox.mjs' },
  { file: 'node/room.mjs', lang: 'js', kind: 'js', first: '// room.mjs' },
  { file: 'node/watch.mjs', lang: 'js', kind: 'js', first: '// watch.mjs' },
  { file: 'node/attach.mjs', lang: 'js', kind: 'js', first: '// attach.mjs' },
  { file: 'node/check.mjs', lang: 'js', kind: 'js', first: '// check.mjs' },
  { file: 'bash/start.sh', lang: 'bash', kind: 'sh', first: '#!/usr/bin/env bash' },
  { file: 'python/poll.py', lang: 'python', kind: 'py', first: '#!/usr/bin/env python3' },
]

const DOC = 'site_official/public/skill/asn-cloud-agent.md'
const FENCE = /^```(\w*)$/

export function findBlocks(docText) {
  const lines = docText.replace(/\r\n/g, '\n').split('\n')
  const found = []
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE.exec(lines[i])
    if (!m || !m[1]) continue
    let j = i + 1
    while (j < lines.length && lines[j] !== '```') j++
    const part = PARTS.find(p => p.lang === m[1] && lines[i + 1].startsWith(p.first))
    if (part) found.push({ part, open: i, close: j, body: lines.slice(i + 1, j).join('\n') })
    i = j
  }
  return { lines, found }
}

export function dropComments(source, kind) {
  const stripped = STRIP[kind](source).split('\n')
  const before = source.split('\n')
  const marks = new Map(commentLines(source, kind).map(c => [c.line - 1, c.text]))
  const kept = []
  const notes = []
  for (let i = 0; i < before.length; i++) {
    if (!marks.has(i)) { kept.push(before[i]); continue }
    const code = stripped[i].trim()
    if (code === '') {
      notes.push({ type: 'line', text: marks.get(i), at: kept.length })
    } else {
      kept.push(stripped[i].trimEnd())
      notes.push({ type: 'tail', text: marks.get(i), code, at: kept.length - 1 })
    }
  }
  return { text: kept.join('\n'), notes, kept }
}

const quote = s => (s.includes('`') ? `\`\` ${s} \`\`` : `\`${s}\``)
const excerpt = s => {
  const t = s.trim().replace(/\s+/g, ' ')
  return t.length > 80 ? t.slice(0, 80) + '…' : t
}

export function explain(notes, kept) {
  const out = []
  for (const n of notes) {
    if (n.type === 'tail') { out.push(`- ${quote(excerpt(n.code))}：${n.text}`); continue }
    let k = n.at
    while (k < kept.length && kept[k].trim() === '') k++
    const head = kept.slice(0, n.at).every(l => l.trim() === '' || l.startsWith('#!'))
    if (head) out.push(`- 檔頭：${n.text}`)
    else out.push(`- ${k < kept.length ? `${quote(excerpt(kept[k]))} 之前` : '檔尾'}：${n.text}`)
  }
  return out
}

export function extract({ repo = repoRoot, docText } = {}) {
  const text = docText ?? fs.readFileSync(path.join(repo, DOC), 'utf8')
  const { lines, found } = findBlocks(text)
  if (found.length !== PARTS.length) throw new Error(`找到 ${found.length} 個區塊，應該是 ${PARTS.length} 個`)
  const files = {}
  const report = []
  const out = []
  let cursor = 0
  for (const b of found) {
    const { text: code, notes, kept } = dropComments(b.body, b.part.kind)
    files[b.part.file] = code + '\n'
    report.push({ file: b.part.file, line: notes.filter(n => n.type === 'line').length, tail: notes.filter(n => n.type === 'tail') })
    out.push(...lines.slice(cursor, b.open))
    const said = explain(notes, kept)
    if (said.length) out.push('這支程式原有的說明（程式本身不放註釋，改寫在這裡）：', '', ...said, '')
    out.push('```' + b.part.lang, `{{檔:${b.part.file}}}`, '```')
    cursor = b.close + 1
  }
  out.push(...lines.slice(cursor))
  return { files, template: out.join('\n'), report }
}

if (isMainScript(import.meta.url)) {
  const base = path.join(repoRoot, 'plugins', 'cloud-agent')
  const { files, template, report } = extract({ docText: process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : undefined })
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(base, f)), { recursive: true })
    fs.writeFileSync(path.join(base, f), c)
  }
  fs.writeFileSync(path.join(base, 'doc', 'asn-cloud-agent.tpl.md'), template)
  for (const r of report) console.log(`${r.file}：整行註釋 ${r.line} 行、行尾註釋 ${r.tail.length} 處`)
  for (const r of report) for (const t of r.tail) console.log(`行尾 ${r.file}：${t.code} ← ${t.text}`)
}
