// 名字當鍵守門（#2479）的搬檔、拆檔放行清單（name-key-baseline/moves.json）。全是純函式。
// 條目 { from: 來源檔, to: 新位置, reason }。和 PR base 比的時候，to 的基準變多只有在下面兩件都成立才放行：
//  ① 來源檔的基準減少量大於等於新增量（拆成幾個檔時，減少量大家分）
//  ② to 新增的每一行命中，在 base 的來源檔裡找得到同一行（一行只能用一次）
// 正式程式區和測試區分開算：測試裡的寫法不能搬成正式程式的額度。

export const checkMoves = entries => entries.flatMap((e, i) => {
  const where = `moves.json ${e.from} → ${e.to}`
  return [
    !(e.from && e.to && e.from !== e.to) && `${where}：from、to 都要寫，而且不能相同`,
    !(e.reason && e.reason.trim().length >= 2) && `${where}：要寫 reason（理由）`,
    entries.findIndex(o => o.from === e.from && o.to === e.to) !== i && `${where}：重複`,
  ].filter(Boolean)
})

const sideOf = block => (block === 'tests' ? 'tests' : 'prod')
const countOf = (blocks, side, rule, file) => Object.entries(blocks)
  .filter(([name]) => sideOf(name) === side)
  .reduce((n, [, b]) => n + (b.rules?.[rule]?.[file] ?? 0), 0)
// 搬進子模組時只會動兩種東西：可見度（pub(super)／pub(in …)）與 super:: 的層數；比對來源檔的行時先抹平，其餘一字不差才算同一行
const canon = text => text.replace(/\bpub(?:\([^)]*\))?\s+/g, '').replace(/\bsuper::super::/g, 'super::')
const linesOf = (hits, side, rule) => hits.filter(h => h.rule === rule && sideOf(h.block) === side).map(h => canon(h.text))
// a 比 b 多出來的行（同樣的行算次數）
const extraLines = (a, b) => {
  const left = [...b]
  return a.filter(line => {
    const i = left.indexOf(line)
    if (i < 0) return true
    left.splice(i, 1)
    return false
  })
}

// 一個來源在某一側、某條規則還剩多少可用的額度與行
function poolOf(pools, from, side, rule, context) {
  const key = `${from}｜${side}｜${rule}`
  if (!pools.has(key)) {
    const drop = countOf(context.baseBlocks, side, rule, from) - countOf(context.headBlocks, side, rule, from)
    pools.set(key, { drop, lines: linesOf(context.baseHits(from), side, rule) })
  }
  return pools.get(key)
}

/**
 * rows：變多的列 [{ block, rule, file, base, now }]。context：{ baseBlocks, headBlocks, headHits, baseHits(檔) → base 上那個檔的命中 }
 * 回傳沒被放行的列（多帶 why 說明差在哪）
 */
export function excuseMoves(rows, moves, context) {
  const pools = new Map()
  return rows.flatMap(row => {
    const into = moves.filter(m => m.to === row.file)
    const sources = into.map(m => m.from)
    if (!sources.length) return [row]
    const countOnly = into.every(m => m.countOnly === true)
    const side = sideOf(row.block)
    const added = extraLines(linesOf(context.headHits.filter(h => h.file === row.file), side, row.rule), linesOf(context.baseHits(row.file), side, row.rule))
    if (added.length < row.now - row.base) return [{ ...row, why: '新增行數對不上基準的增加量' }]
    for (const line of added) {
      const pool = sources.map(f => poolOf(pools, f, side, row.rule, context)).find(p => p.drop > 0 && (countOnly || p.lines.includes(line)))
      if (!pool) return [{ ...row, why: countOnly ? '來源減少量不夠' : `「${line.slice(0, 80)}」在 base 的來源檔找不到，或來源減少量不夠` }]
      pool.drop--
      if (pool.lines.includes(line)) pool.lines.splice(pool.lines.indexOf(line), 1)
    }
    return []
  })
}
