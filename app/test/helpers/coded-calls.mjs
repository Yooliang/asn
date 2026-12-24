import { rustProd, rustShape } from './rust-source-scan.mjs'

const CALL = /(?<!\w)coded\s*\(/g
const LITERAL = /^"([^"\\]*)"$/
const RAW_ERROR = /(?<![\w"])(e|err|error|why|reason|cause|msg|message|detail|stderr)(?![\w"])/

const argsAt = (src, shape, open) => {
  const parts = []
  let depth = 0, from = open + 1
  for (let i = open; i < shape.length; i++) {
    if ('([{'.includes(shape[i])) depth++
    else if (')]}'.includes(shape[i])) depth--
    if (depth === 0 || (depth === 1 && shape[i] === ',')) { parts.push(src.slice(from, i).trim()); from = i + 1 }
    if (depth === 0) return parts.filter(Boolean)
  }
  return []
}
const inside = (text, open) => argsAt(text, rustShape(text), text.indexOf(open))

export const codedCalls = source => {
  const src = rustProd(source.replaceAll('\r\n', '\n')), shape = rustShape(src)
  return [...shape.matchAll(CALL)].filter(m => !/\bfn\s+$/.test(shape.slice(0, m.index))).map(m => {
    const line = src.slice(0, m.index).split('\n').length
    const [domain, word, list, ...more] = argsAt(src, shape, m.index + m[0].length - 1)
    const d = LITERAL.exec(domain ?? ''), w = LITERAL.exec(word ?? '')
    if (!d || !w || more.length || !/^&\[/.test(list ?? '')) return { line, literal: false }
    const pairs = inside(list, '[').map(p => (p.startsWith('(') ? inside(p, '(') : []))
    const literal = pairs.every(p => p.length === 2 && LITERAL.test(p[0]))
    return { line, literal, domain: d[1], word: w[1], params: literal ? pairs.map(p => ({ slot: LITERAL.exec(p[0])[1], value: p[1] })) : [] }
  })
}

const slotsOf = sentence => new Set([...String(sentence).matchAll(/\{(\w+)\}/g)].map(m => m[1]))
const inTable = (table, key) => table[key] ?? table[`${key}_other`]
const listed = set => [...set].join('、') || '（沒有）'

export const codedProblems = (source, file, { zh, en, code, max }) => codedCalls(source).flatMap(c => {
  const at = `${file}:${c.line}`
  if (!c.literal) return [`${at} 領域、名稱、參數名要直接寫在 coded(…) 裡，守門才查得到`]
  const said = `${c.domain}:${c.word}`, key = `err.${c.domain}.${c.word}`
  if (said.length > max || !new RegExp(code).test(said)) return [`${at} 代碼寫法不對：${said}`]
  const missing = [['zh-Hant', zh], ['en', en]].filter(([, table]) => !inTable(table, key)).map(([lang]) => `${at} shared/i18n/${lang}.json 沒有 ${key}`)
  if (missing.length) return missing
  const want = slotsOf(inTable(zh, key)), given = new Set(c.params.map(p => p.slot))
  const wrong = want.size !== given.size || [...want].some(s => !given.has(s)) ? [`${at} ${key} 要的參數是 ${listed(want)}，給的是 ${listed(given)}`] : []
  return wrong.concat(c.params.filter(p => RAW_ERROR.test(p.value)).map(p => `${at} 參數 ${p.slot} 看起來是錯誤原文（${p.value}）：原文只寫進記錄，不放進參數`))
})
