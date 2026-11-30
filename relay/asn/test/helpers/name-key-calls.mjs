// 名字當鍵守門（#2479）判斷一處 R7 命中是不是「呼叫某支資料庫函式時，直接傳給它的 p_* 參數」。全是純函式。
// 認得的寫法：
//  - 名字當引數：x.rpc("名字", {…})、rpc(db, "名字", {…})、call(deps, "名字", {…})，以及個別檔案自己包的那一層（FILE_CALLERS）
//  - 字串裡的 SQL：select schema.名字(p_x => …)
// 物件的鍵要寫在直接傳進呼叫的物件裡：運算式回呼、展開、三元可以；區塊本體、先存變數不算。
import { closingParen, enclosingParen, enclosingBraces } from './name-key-parens.mjs'

const CALLERS = Object.freeze(['rpc', 'call'])
const FILE_CALLERS = Object.freeze({ 'supabase/functions/_shared/groups.ts': Object.freeze(['run']) })

// 字串內容換成空白（長度、換行不變）：配括號時字串裡的括號不算
const blankStrings = code => code.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\[\s\S]|[^\\`])*`/g,
  s => s[0] + s.slice(1, -1).replace(/[^\n]/g, ' ') + s[0])

// 這個左括號是不是一次呼叫（前面緊接名字、右括號這類）；展開、三元、箭頭函式回傳值外面那層只是分組
const isCallParen = (code, open) => {
  const before = code.slice(0, open).trimEnd()
  return !before.endsWith('=>') && /(?:[\w$)\]>]|\?\.)$/.test(before)
}

// index 直接屬於 open 這次呼叫：中間不隔著另一次呼叫
function directlyIn(code, open, index) {
  for (let p = enclosingParen(code, index); p >= 0; p = enclosingParen(code, p)) {
    if (p === open) return true
    if (isCallParen(code, p)) return false
  }
  return false
}

// 物件字面值的左大括號前面只准是這些：( , : [ ? && || ?? ...（其他像 =>、)、=、>、識別字都不算直接傳）
const LITERAL_BEFORE = /(?:[(,:[?]|&&|\|\||\.\.\.)$/
// open 這次呼叫到 index 之間，每一層包住 index 的 { 都是直接寫在引數裡的物件
function inArgumentLiteral(shape, open, index) {
  const braces = enclosingBraces(shape, open, index)
  return braces.length > 0 && braces.every(b => LITERAL_BEFORE.test(shape.slice(0, b).trimEnd()))
}

const around = (code, index, length) => [code.slice(0, index).trimEnd(), code.slice(index + length).trimStart()]
// 物件的鍵：{ p_x: …、{ p_x }、, p_x,
const isObjectKey = (shape, index, key) => {
  if (!shape.startsWith(key, index)) return false
  const [before, after] = around(shape, index, key.length)
  return /[{,]$/.test(before) && /^[:,}]/.test(after)
}
// SQL 的具名引數：(p_x => …、, p_x := …
const isSqlNamed = (code, index, key) => {
  const [before, after] = around(code, index, key.length)
  return /[(,]$/.test(before) && /^(?:=>|:=)/.test(after)
}

// 名字字串直接是 rpc／call 的引數（前面最多兩個變數）：回傳那次呼叫的左括號位置
function namedCalls(code, shape, file, name) {
  const callers = [...CALLERS, ...(FILE_CALLERS[file] ?? [])].join('|')
  const callee = new RegExp(`(?<![\\w$])(?:${callers})\\s*(?:<[^()]*>)?\\s*$`)
  return [...code.matchAll(new RegExp(`(["'\`])(?:public\\.)?${name}\\1`, 'g'))].flatMap(m => {
    if (shape[m.index] !== m[1]) return []   // 寫在另一個字串裡
    const open = enclosingParen(shape, m.index)
    const direct = open >= 0 && /^\s*(?:[\w$.]+\s*,\s*){0,2}$/.test(shape.slice(open + 1, m.index)) &&
      /^\s*[,)]/.test(shape.slice(m.index + m[0].length))
    return direct && callee.test(shape.slice(0, open)) ? [open] : []
  })
}

// 字串裡的 SQL 呼叫（要寫 schema）：回傳左括號位置
const sqlCalls = (code, shape, schema, name) =>
  [...code.matchAll(new RegExp(`(?<![\\w.])(?:${schema}|public)\\.${name}\\s*\\(`, 'g'))]
    .filter(m => shape[m.index] === ' ').map(m => m.index + m[0].length - 1)

/**
 * hits 裡屬於「呼叫 fn 時直接傳的參數」的那些。params 是 fn 簽名裡的參數名；不在裡面的鍵不算。
 * call：{ file, fn: "schema.函式", params }
 */
export function callParamHits(code, { file, fn, params }, hits) {
  const [schema, name] = fn.split('.')
  const shape = blankStrings(code)
  const asArgument = namedCalls(code, shape, file, name)
  const inSql = sqlCalls(code, shape, schema, name)
  const inRange = (text, open, index) => index > open && index < closingParen(text, open) && directlyIn(text, open, index)
  return hits.filter(({ index }) => {
    const key = /^p_\w+/.exec(code.slice(index))?.[0]
    if (!key || !params.includes(key.toLowerCase())) return false
    return (isObjectKey(shape, index, key) && asArgument.some(open => inRange(shape, open, index) && inArgumentLiteral(shape, open, index))) ||
      (isSqlNamed(code, index, key) && inSql.some(open => inRange(code, open, index)))
  })
}
