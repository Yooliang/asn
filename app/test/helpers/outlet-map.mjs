import fs from 'node:fs'
import path from 'node:path'

export const DOC = 'docs/唯一出口.md'
export const FOLDER = 'docs/唯一出口'
export const HEADER = ['要做的事', '唯一出口', '怎麼用（一句話）', '守門測試', '還沒收斂的副本']

export function splitRow(line) {
  const cells = []
  let cur = ''
  let inCode = false
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\' && body[i + 1] === '|') { cur += '|'; i++; continue }
    if (c === '`') inCode = !inCode
    if (c === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue }
    cur += c
  }
  cells.push(cur.trim())
  return cells
}

export function parseMap(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n')
  const isHeader = l => l.trim().startsWith('|') && splitRow(l).join('\u0000') === HEADER.join('\u0000')
  const heads = lines.map((l, i) => (isHeader(l) ? i : -1)).filter(i => i >= 0)
  if (heads.length !== 1) return { tables: heads.length, rows: [] }
  const rows = []
  for (let i = heads[0] + 2; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push({ line: i + 1, cells: splitRow(lines[i]) })
  const sep = lines[heads[0] + 1] ?? ''
  return { tables: 1, sepOk: /^\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(sep.trim()), rows }
}

export const ticked = cell => [...String(cell).matchAll(/`([^`]+)`/g)].map(m => m[1])
export const isPathLike = s => /[/.]/.test(s) && !/\s/.test(s)
export const isNameLike = s => /^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*(\(\)|!)?$/.test(s)
export const pathsIn = cell => ticked(cell).filter(isPathLike)

const PARTS = [HEADER[1], '怎麼用', HEADER[3], HEADER[4]]
const cellText = s => s.split(/`([^`]*)`/).map((t, i) => (i % 2 ? `\`${t}\`` : t.replaceAll('|', '\\|'))).join('')

const PLACEHOLDER = HEADER[0]

export function readShard(text) {
  const [head, ...rest] = String(text).replace(/\r\n/g, '\n').trim().split(/^## /m)
  const task = /^# ([^\n]+)$/.exec(head.trim())?.[1].trim()
  const parts = rest.map(p => [p.split('\n')[0].trim(), p.split('\n').slice(1).map(l => l.trim()).filter(Boolean).join(' ')])
  if (!task || parts.map(([name]) => name).join() !== PARTS.join()) return { why: `要正好是一行「# 要做的事」，下面依序四段：${PARTS.map(n => `「## ${n}」`).join('、')}` }
  if (task === PLACEHOLDER) return { why: `第一行的「${PLACEHOLDER}」要換成真的那件事` }
  if (/^# /m.test(rest.join('\n'))) return { why: '一個檔只登記一件事，「# 」開頭的只能有第一行' }
  const cells = [task, ...parts.map(([, body]) => body)]
  if (cells.some(c => c.split('`').length % 2 === 0)) return { why: '有一段的反引號沒有成對' }
  return { cells }
}

export function joinShards(md, shards) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n')
  const last = parseMap(md).rows.at(-1)?.line ?? lines.length
  const read = shards.map(({ file, text }) => ({ file, ...readShard(text) }))
  const good = read.filter(r => r.cells)
  return {
    md: [...lines.slice(0, last), ...good.map(r => `| ${r.cells.map(cellText).join(' | ')} |`), ...lines.slice(last)].join('\n'),
    fileAt: new Map(good.map((r, i) => [last + i + 1, r.file])),
    errors: read.filter(r => !r.cells).map(r => `${r.file}：${r.why}`),
  }
}

export function readOutlets(root) {
  const folder = path.join(root, FOLDER)
  const all = fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }).filter(f => !f.name.startsWith('.')) : []
  const isShard = f => f.isFile() && f.name.endsWith('.md')
  const joined = joinShards(fs.readFileSync(path.join(root, DOC), 'utf8'), all.filter(isShard).map(f => f.name).sort().map(name => ({ file: `${FOLDER}/${name}`, text: fs.readFileSync(path.join(folder, name), 'utf8') })))
  return { ...joined, errors: [...joined.errors, ...all.filter(f => !isShard(f)).map(f => `${FOLDER}/${f.name}：這裡只放 .md 檔，不放子資料夾和別的檔`)] }
}

export const findOutlets = ({ md, fileAt }, keywords, { any = false } = {}) => parseMap(md).rows
  .filter(r => keywords[any ? 'some' : 'every'](k => r.cells.join('\n').toLowerCase().includes(k.toLowerCase())))
  .map(r => ({ task: r.cells[0], at: fileAt.get(r.line) ?? `${DOC}:${r.line}` }))

export function formatOutlets(found, errors, limit) {
  const shown = limit ? found.slice(0, limit) : found
  const more = found.length - shown.length
  return [
    ...(found.length ? ['', `登記過的唯一出口 ${found.length} 個：`, ...shown.map(o => `  ${o.task}（${o.at}）`)] : []),
    ...(more ? [`還有 ${more} 個沒印，請加關鍵字縮小範圍（或加 --limit 0 全部印出）。`] : []),
    ...(errors.length ? ['', '這些登記讀不懂，沒有搜到裡面：', ...errors.map(e => `  ${e}`)] : []),
  ].map(l => `${l}\n`).join('')
}
