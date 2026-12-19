import { tokenize, stripTestItems, collectEdges, testOnlyFiles, matchTok } from './owner-sign-scan.mjs'

const pv = (toks, i, v) => toks[i]?.t === 'p' && toks[i].v === v
const id = (toks, i, v) => toks[i]?.t === 'id' && (v === undefined || toks[i].v === v)

function depths(toks) {
  const out = []
  let d = 0
  for (const t of toks) {
    if (t.t === 'p' && t.v === '}') d--
    out.push(d)
    if (t.t === 'p' && t.v === '{') d++
  }
  return out
}

function blockEnd(toks, depth, from) {
  const base = depth[from]
  for (let k = from + 1; k < toks.length; k++) {
    if (pv(toks, k, '}') && depth[k] < base) return k
  }
  return toks.length
}

function isDiscardWrapperUse(toks, k) {
  let head = pv(toks, k - 1, '&') ? k - 1 : k
  let outerParen = -1
  while (pv(toks, head - 1, '(')) {
    outerParen = head - 1
    head = outerParen
    if (id(toks, head - 1, 'Some') || id(toks, head - 1, 'Ok')) head--
  }
  if (outerParen < 0) return false
  const before = toks[head - 1]
  if (before?.t === 'p' && before.v === '=' && id(toks, head - 2, '_')) return true
  const closeAt = matchTok(toks, outerParen, '(', ')')
  const afterClose = toks[closeAt]
  if (afterClose?.t === 'p' && afterClose.v === '.' && (id(toks, closeAt + 1, 'is_some') || id(toks, closeAt + 1, 'is_none'))) return true
  return before?.t === 'p' && [';', '{', '}'].includes(before.v) && afterClose?.t === 'p' && afterClose.v === ';'
}

function isPassingUse(toks, k) {
  if (isDiscardWrapperUse(toks, k)) return false
  let p = k - 1
  if (pv(toks, p, '&')) p--
  const prev = toks[p]
  const next = toks[k + 1]
  const argPrev = prev?.t === 'p' && (prev.v === '(' || prev.v === ',')
  if (argPrev && next?.t === 'p' && [',', ')', '.', '?'].includes(next.v)) return true
  if (prev?.t === 'p' && (prev.v === '{' || prev.v === ';') && next?.t === 'p' && (next.v === '}' || next.v === ',')) return true
  if (prev?.t === 'p' && prev.v === ':' && next?.t === 'p' && (next.v === ',' || next.v === '}')) return true
  return false
}

function hasPassingUse(toks, name, from, end) {
  for (let k = from; k < end; k++) {
    if (id(toks, k, 'let') && (id(toks, k + 1, name) || (pv(toks, k + 1, '(') && id(toks, k + 2, name)))) return false
    if (pv(toks, k, '|') && id(toks, k + 1, name)) return false
    if (id(toks, k, 'for') && id(toks, k + 1, name)) return false
    if ((id(toks, k, 'Some') || id(toks, k, 'Ok')) && pv(toks, k + 1, '(') && id(toks, k + 2, name) && pv(toks, k + 3, ')') && (pv(toks, k + 4, '=>') || pv(toks, k + 4, '='))) return false
    if (id(toks, k, name) && pv(toks, k + 1, '=') && !id(toks, k - 1, 'let') && !pv(toks, k - 1, '.')) return false
    if (!id(toks, k, name)) continue
    if (pv(toks, k - 1, '.') || pv(toks, k - 1, '::')) continue
    if (id(toks, k - 1, 'let')) continue
    if (isPassingUse(toks, k)) return true
  }
  return false
}

function bindingBefore(toks, i) {
  let start = i - 1
  while (start >= 0 && !pv(toks, start, ';') && !pv(toks, start, '{') && !pv(toks, start, '}')) start--
  const seg = []
  for (let k = start + 1; k < i; k++) seg.push(k)
  const letAt = seg.find(k => id(toks, k, 'let'))
  if (letAt !== undefined) {
    let k = letAt + 1
    if (id(toks, k, 'mut')) k++
    if (id(toks, k, '_')) return { discard: true }
    if (pv(toks, k, '(') && toks[k + 1]?.t === 'id') return { name: toks[k + 1].v, at: k + 1 }
    if ((id(toks, k, 'Some') || id(toks, k, 'Ok')) && pv(toks, k + 1, '(') && toks[k + 2]?.t === 'id') return { name: toks[k + 2].v, at: k + 2 }
    if (toks[k]?.t === 'id' && seg.some(j => j > k && id(toks, j, 'match'))) return { match: true }
    if (toks[k]?.t === 'id') return { name: toks[k].v, at: k }
    return { unknown: true }
  }
  if (seg.some(k => id(toks, k, 'match'))) return { match: true }
  const eq = seg.filter(k => pv(toks, k, '=')).pop()
  if (eq !== undefined && toks[eq - 1]?.t === 'id' && !pv(toks, eq - 2, '.')) return { name: toks[eq - 1].v, at: eq - 1 }
  return null
}

function matchBinding(toks, callEnd) {
  let k = callEnd
  if (pv(toks, k, '.') && id(toks, k + 1, 'await')) k += 2
  if (!pv(toks, k, '{')) return null
  const end = matchTok(toks, k, '{', '}')
  for (let j = k + 1; j + 4 < end; j++) {
    if ((id(toks, j, 'Some') || id(toks, j, 'Ok')) && pv(toks, j + 1, '(') && toks[j + 2]?.t === 'id' && pv(toks, j + 3, ')') && pv(toks, j + 4, '=>')) {
      return { name: toks[j + 2].v, at: j + 2, searchFrom: j + 5, limit: end }
    }
  }
  return { unknown: true }
}

export function scanSigningTokenPass(sources) {
  const tokenized = new Map([...sources].map(([name, src]) => [name, tokenize(src)]))
  const { edges } = collectEdges(sources, tokenized)
  const testOnly = testOnlyFiles(sources, edges)
  const bad = []
  let bindings = 0
  for (const [name, rawToks] of tokenized) {
    if (testOnly.has(name)) continue
    const { toks } = stripTestItems(rawToks)
    const depth = depths(toks)
    for (let i = 0; i < toks.length; i++) {
      if (!id(toks, i, 'signing_token') && !id(toks, i, 'signing_token_checked')) continue
      if (id(toks, i - 1, 'fn')) continue
      if (!pv(toks, i + 1, '(')) {
        bad.push(`${name}：${toks[i].v} 不是呼叫的提及（別名或引用）守門看不出簽章有沒有傳下去`)
        continue
      }
      const callEnd = matchTok(toks, i + 1, '(', ')')
      const binding = bindingBefore(toks, i)
      if (binding?.discard) {
        bad.push(`${name}：取了本人簽章卻丟掉（let _ = ${toks[i].v}(…)）`)
        continue
      }
      if (binding?.unknown) {
        bad.push(`${name}：${toks[i].v} 的綁定形狀守門認不得，請改成 let 變數再傳下去的寫法`)
        continue
      }
      if (binding?.match) {
        const arm = matchBinding(toks, callEnd)
        if (!arm || arm.unknown) {
          bad.push(`${name}：match ${toks[i].v}(…) 沒有 Some／Ok 綁定，簽章可能被丟掉`)
          continue
        }
        bindings++
        if (!hasPassingUse(toks, arm.name, arm.searchFrom, arm.limit)) {
          bad.push(`${name}：match 取到的簽章 ${arm.name} 沒有傳給任何呼叫`)
        }
        continue
      }
      if (binding?.name) {
        bindings++
        const end = blockEnd(toks, depth, binding.at)
        if (!hasPassingUse(toks, binding.name, callEnd, end)) {
          bad.push(`${name}：取了本人簽章 ${binding.name} 卻沒有傳給任何呼叫（傳 None 或只檢查不用都算）`)
        }
        continue
      }
      let k = callEnd
      if (pv(toks, k, '.') && id(toks, k + 1, 'await')) k += 2
      let segStart = i - 1
      while (segStart >= 0 && !pv(toks, segStart, ';') && !pv(toks, segStart, '{') && !pv(toks, segStart, '}')) segStart--
      const returned = toks.slice(segStart + 1, i).some(t => t.t === 'id' && t.v === 'return')
      if (pv(toks, k, ';') && !returned) {
        bad.push(`${name}：${toks[i].v}(…) 的結果被直接丟掉`)
      }
    }
  }
  return { bad, bindings, testOnly }
}
