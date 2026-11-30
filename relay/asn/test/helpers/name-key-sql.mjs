// 名字當鍵守門（#2479）讀 SQL 函式定義的工具：定義的範圍與參數簽名。全是純函式，吃去掉註解的程式碼。
import { closingParen } from './name-key-parens.mjs'

// 單引號字串（含 E'…'）、雙引號識別字、$tag$ 字串；由左到右切，誰先開頭算誰的
const QUOTED = /(?<![\w$])[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|(?<![\w$])(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?\1/g
const blank = s => s.replace(/[^\n]/g, ' ')

// 雙引號裡只是一個普通識別字（像 "p_name"）時保留，參數名才讀得到
const PLAIN_IDENTIFIER = /^"[A-Za-z_]\w*"$/

/** 字串、$tag$ 與雙引號裡的內容換成空白（引號與標籤留著，長度、換行不變）。找函式定義只看這一份：寫在引號裡的定義不算 */
export const sqlShape = code => code.replace(QUOTED, (s, tag) => {
  if (PLAIN_IDENTIFIER.test(s)) return s
  const head = tag ? tag.length : s[0] === '"' ? 1 : s.indexOf("'") + 1
  const tail = tag ? tag.length : 1
  return s.slice(0, head) + blank(s.slice(head, -tail)) + s.slice(-tail)
})

// ── 參數 ──
const MODE = /^(?:in|out|inout|variadic)$/i
// 好幾個字組成的型別：沒有參數名時，第一個字不是名字
const MULTI_WORD = /^(?:double precision|character varying|bit varying|timestamp with(?:out)? time zone|time with(?:out)? time zone)(?![\w$])/
const ALIASES = Object.freeze({
  int: 'integer', int4: 'integer', int2: 'smallint', int8: 'bigint', bool: 'boolean', float4: 'real', float8: 'double precision', decimal: 'numeric',
  varchar: 'character varying', char: 'character', timestamptz: 'timestamp with time zone', timestamp: 'timestamp without time zone',
  timetz: 'time with time zone', time: 'time without time zone',
})
const normalizeType = type => {
  const [, core, array] = /^(.*?)((?:\s*\[\s*\d*\s*\])*)$/.exec(type.toLowerCase().replace(/\s+/g, ' ').trim().replace(/^pg_catalog\./, ''))
  return `${ALIASES[core] ?? core}${array.replace(/[\s\d]/g, '')}`
}

// 一個參數 → { name: 小寫的參數名或 null, type: 正規化的型別, out: 只出不進 }；預設值與型別的長度精度不算
function parseParam(text) {
  const bare = text.replace(/(?:(?<![\w$])default(?![\w$])|:?=)[\s\S]*$/i, '').replace(/\([^()]*\)/g, ' ').replace(/\s+(?=\[)/g, '')
  const all = bare.trim().split(/\s+/)
  const words = all.filter(w => !MODE.test(w))
  const unnamed = words.length < 2 || MULTI_WORD.test(words.join(' ').toLowerCase())
  return {
    name: unnamed ? null : words[0].toLowerCase(),
    type: normalizeType(words.slice(unnamed ? 0 : 1).join(' ')),
    out: all.some(w => /^out$/i.test(w)),
  }
}

// 照最外層的逗號切開
function splitTopLevel(body) {
  const parts = []
  let depth = 0
  let from = 0
  for (let i = 0; i <= body.length; i++) {
    if (body[i] === '(') depth++
    else if (body[i] === ')') depth--
    else if (i === body.length || (body[i] === ',' && depth === 0)) { parts.push(body.slice(from, i)); from = i + 1 }
  }
  return parts.filter(p => p.trim())
}

/** 認函式用的簽名：輸入參數的型別照順序排 */
export const signatureOf = params => params.filter(p => !p.out).map(p => p.type).join(', ')

// ── 定義的範圍 ──
// 參數列之後、同一個敘述裡的 as $tag$ … $tag$：回收尾標籤後面的位置，沒有回 null
function bodyEnd(shape, from) {
  const rest = shape.slice(from)
  const stop = rest.search(/;|(?<![\w$])create(?![\w$])/i)
  const as = /(?<![\w$])as\s+(\$(?:[A-Za-z_]\w*)?\$)/i.exec(stop < 0 ? rest : rest.slice(0, stop))
  if (!as) return null
  const close = rest.indexOf(as[1], as.index + as[0].length)
  return close < 0 ? null : from + close + as[1].length
}

/**
 * 一個 SQL 檔裡函式 name（schema.函式）的每一份定義：{ range: [起, 迄], params }。
 * 範圍從 create 到自己的本體收尾；沒有自己的 as $tag$ 本體時是空範圍 [起, 起]
 */
export function sqlDefinitions(code, name) {
  const shape = sqlShape(code)
  const head = new RegExp(`(?<![\\w$])create\\s+(?:or\\s+replace\\s+)?function\\s+${name.replace(/\./g, '\\.')}\\s*\\(`, 'gi')
  return [...shape.matchAll(head)].map(m => {
    const open = m.index + m[0].length - 1
    const close = closingParen(shape, open)
    if (close < 0) return { range: [m.index, m.index], params: [] }
    return { range: [m.index, bodyEnd(shape, close + 1) ?? m.index], params: splitTopLevel(shape.slice(open + 1, close)).map(parseParam) }
  })
}

/** 一個 SQL 檔裡對函式 name 的每一個 drop function 敘述（一個敘述一支）：{ index, signature }。字串裡寫的不算 */
export function sqlDrops(code, name) {
  const shape = sqlShape(code)
  const head = new RegExp(`(?<![\\w$])drop\\s+function\\s+(?:if\\s+exists\\s+)?${name.replace(/\./g, '\\.')}\\s*\\(`, 'gi')
  return [...shape.matchAll(head)].flatMap(m => {
    const open = m.index + m[0].length - 1
    const close = closingParen(shape, open)
    return close < 0 ? [] : [{ index: m.index, signature: signatureOf(splitTopLevel(shape.slice(open + 1, close)).map(parseParam)) }]
  })
}

/** 入口函式在 SQL 檔裡的範圍（裡面的比對放行） */
export const sqlFunctionRanges = (code, names) => names.flatMap(name => sqlDefinitions(code, name).map(d => d.range))
