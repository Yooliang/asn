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
