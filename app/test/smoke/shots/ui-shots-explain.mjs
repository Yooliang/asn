import { decodePng, diffLines } from './ui-shots-lib.mjs'
import { diffStats } from './ui-shots-repeat.mjs'

const SNAP_RECT = /^(\S+) @(-?\d+),(-?\d+) (\d+)x(\d+)/
const EXPLAIN_STRUCT_LINES = 8

export const elementsInBox = (lines, box, limit = 4) => {
  if (!Array.isArray(lines) || !box || box.minX === null) return []
  const hits = []
  for (const line of lines) {
    const m = SNAP_RECT.exec(line)
    if (!m) continue
    const x = +m[2], y = +m[3], w = +m[4], h = +m[5]
    if (x > box.maxX || y > box.maxY || x + Math.max(w, 1) <= box.minX || y + Math.max(h, 1) <= box.minY) continue
    hits.push({ area: w * h, text: line.split(' | ')[0].slice(0, 120) })
  }
  return hits.sort((a, b) => a.area - b.area).slice(0, limit).map(h => h.text)
}

const rgba = (d, o) => `${d[o]},${d[o + 1]},${d[o + 2]},${d[o + 3]}`

export const colorChanges = (a, b, limit = 3) => {
  if (a.width !== b.width || a.height !== b.height) return []
  const count = new Map()
  for (let o = 0; o < a.data.length; o += 4) {
    if (a.data[o] === b.data[o] && a.data[o + 1] === b.data[o + 1] && a.data[o + 2] === b.data[o + 2] && a.data[o + 3] === b.data[o + 3]) continue
    const k = `${rgba(a.data, o)} → ${rgba(b.data, o)}`
    count.set(k, (count.get(k) ?? 0) + 1)
  }
  return [...count].sort((x, y) => y[1] - x[1]).slice(0, limit).map(([k, n]) => `${k}（${n} 個）`)
}

const decodeSide = side => {
  if (!side?.png) return { img: null, why: '沒有截圖' }
  try { return { img: decodePng(side.png), why: '' } } catch (e) { return { img: null, why: `截圖解不開：${e.message}` } }
}

export const explainRow = (row, { base = null, next = null } = {}) => {
  const out = []
  if (row.error) out.push(`原因：${row.error}`)
  if (row.newProbe) out.push(`新版探針沒走完：${row.newProbe}`)
  if (row.baseProbe) out.push(`基準探針沒走完：${row.baseProbe}`)
  if (row.note) out.push(`備註：${row.note}`)
  if (base || next) {
    const a = decodeSide(base), b = decodeSide(next)
    if (!a.img || !b.img) out.push(`像素沒比：基準${a.why || '有截圖'}、新版${b.why || '有截圖'}`)
    else {
      const s = diffStats(a.img, b.img)
      if (s.sizeMismatch) out.push(`尺寸不同：${s.sizeMismatch}`)
      else if (s.count) {
        out.push(`像素差：${s.count} 個（佔 ${(s.count / (a.img.width * a.img.height) * 100).toFixed(3)}%），最大色差 ${s.maxDelta}，外框 x=${s.minX} y=${s.minY} 寬=${s.maxX - s.minX + 1} 高=${s.maxY - s.minY + 1}`)
        out.push(`顏色變化（基準 → 新版，RGBA）：${colorChanges(a.img, b.img).join('；')}`)
        out.push(`基準外框內的元素：${elementsInBox(base.lines, s).join('；') || '結構快照沒有對到元素'}`)
        out.push(`新版外框內的元素：${elementsInBox(next.lines, s).join('；') || '結構快照沒有對到元素'}`)
      }
    }
  }
  if (row.structDiff && Array.isArray(base?.lines) && Array.isArray(next?.lines)) {
    const t = diffLines(base.lines, next.lines).text.split('\n').filter(Boolean)
    out.push(`結構差異 ${t.length} 行${t.length > EXPLAIN_STRUCT_LINES ? `（只列前 ${EXPLAIN_STRUCT_LINES} 行）` : ''}：`, ...t.slice(0, EXPLAIN_STRUCT_LINES).map(l => `  ${l.slice(0, 200)}`))
  }
  return out
}
