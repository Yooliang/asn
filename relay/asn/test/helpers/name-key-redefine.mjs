// 名字當鍵守門（#2479）的函式重定義放行清單（name-key-baseline/redefine.json）。全是純函式，條件全由機器檢查。
// 兩種條目同一個格式 { file, fn: "schema.函式", count, reason, task: "E2" }：
//  - migration：重新定義切點以前就存在、參數帶名字的函式。
//  - Edge 函式與 SQL 測試：多出來的命中只能是呼叫既有函式。
import { findR7, sqlFunctionRanges } from './name-key-rules.mjs'
import { isNameParam } from './name-key-words.mjs'
import { MIGRATIONS, sourcesOf, versionOf } from './name-key-scan.mjs'
import { closingParen, enclosingParen } from './name-key-parens.mjs'

export const REMOVE_TASK = 'E2'
const isMigration = f => f.startsWith(MIGRATIONS) && f.endsWith('.sql')
const isCaller = f => /^supabase\/functions\/.+\.ts$/.test(f) || /^tests\/\w+_sql\.test\.mjs$/.test(f)
const within = ranges => index => ranges.some(([a, b]) => index >= a && index < b)

const shapeErrors = (e, i, all) => [
  !(e.file && /^[a-z_]+\.\w+$/.test(e.fn ?? '')) && '要寫 file，fn 要寫成「schema.函式」',
  !(Number.isInteger(e.count) && e.count >= 1) && 'count 要是正整數',
  !(e.reason && e.reason.trim().length >= 2) && '要寫 reason（理由）',
  e.task !== REMOVE_TASK && `task 要寫移除任務 ${REMOVE_TASK}`,
  all.findIndex(o => o.file === e.file) !== i && '一個檔只能有一條',
  !(isMigration(e.file ?? '') || isCaller(e.file ?? '')) && 'file 只能是 migration、supabase/functions 底下的 .ts、或 tests/ 的 *_sql.test.mjs',
].filter(Boolean)

// 參數清單裡的名字類參數：照最外層的逗號切，跳過 in／out；只有型別、沒有名字的不算
function nameParams(code, start) {
  const open = code.indexOf('(', start)
  const body = code.slice(open + 1, closingParen(code, open))
  const parts = []
  let depth = 0
  let from = 0
  for (let i = 0; i <= body.length; i++) {
    if (body[i] === '(') depth++
    else if (body[i] === ')') depth--
    else if (i === body.length || (body[i] === ',' && depth === 0)) { parts.push(body.slice(from, i)); from = i + 1 }
  }
  return parts.map(p => p.trim().split(/\s+/).filter(w => !/^(?:in|out|inout|variadic)$/i.test(w)))
    .filter(words => words.length > 1 && isNameParam(words[0])).map(words => words[0].toLowerCase())
}

/** 一個 migration 裡某函式的定義：名字類參數、本體範圍內的 R7 命中數；沒定義回 null */
export function definitionOf(code, fn) {
  const ranges = sqlFunctionRanges(code, [fn])
  if (!ranges.length) return null
  const inside = within(ranges)
  return { ranges, params: [...new Set(ranges.flatMap(([a]) => nameParams(code, a)))], hits: findR7(code).filter(inside).length }
}

/** 版本號小於 before 的 migration 裡，最後一次定義 fn 的那一版；沒有回 null */
export function previousDefinition(migrations, fn, before) {
  const older = migrations.filter(m => versionOf(m.file) < before).sort((a, b) => versionOf(a.file).localeCompare(versionOf(b.file)))
  for (let i = older.length - 1; i >= 0; i--) {
    const found = definitionOf(sourcesOf(older[i].file, older[i].text)[0].code, fn)
    if (found) return { file: older[i].file, ...found }
  }
  return null
}

// migration：命中全在該函式內、更早已有該函式、名字類參數是舊簽名的子集、命中數不超過前一版
function redefinition(e, hits, { migrations, cutoff }) {
  if (versionOf(e.file) <= cutoff) return { errors: [`migration 版本號要大於切點 ${cutoff}`] }
  const own = migrations.find(m => m.file === e.file)
  if (!own) return { errors: ['找不到這個 migration'] }
  const now = definitionOf(sourcesOf(own.file, own.text)[0].code, e.fn)
  if (!now) return { errors: [`這個檔沒有定義 ${e.fn}`] }
  const prev = previousDefinition(migrations, e.fn, versionOf(e.file))
  if (!prev) return { errors: [`更早的 migration 沒有 ${e.fn}：只能重新定義已經存在的函式`] }
  const inside = within(now.ranges)
  const outside = hits.filter(h => !inside(h.index))
  const added = now.params.filter(p => !prev.params.includes(p))
  const errors = [
    hits.length !== e.count && `count 寫 ${e.count}，這個檔實際命中 ${hits.length} 處，要相等`,
    outside.length > 0 && `有命中在 ${e.fn} 之外（第 ${outside.map(h => h.line).join('、')} 行）`,
    added.length > 0 && `名字類參數 ${added.join('、')} 不在舊簽名（${prev.file}）裡`,
    now.hits > prev.hits && `新定義命中 ${now.hits} 處，超過前一版（${prev.file}）的 ${prev.hits} 處`,
  ].filter(Boolean)
  return { errors, allowed: errors.length ? [] : hits }
}

// 字串內容換成空白：配括號時字串裡的括號不算
const blankStrings = code => code.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, s => s[0] + ' '.repeat(s.length - 2) + s[0])

/** 呼叫 fn 的範圍：rpc("名字", …) 這類（包住名字字串的那一層括號），以及字串裡的 SQL「名字(…)」 */
export function callRanges(code, fn) {
  const [schema, name] = fn.split('.')
  const shape = blankStrings(code)
  // 名字字串要直接是呼叫的引數：和左括號之間不能隔著大括號、中括號或分號
  const asArgument = at => { const open = enclosingParen(shape, at); return open >= 0 && !/[{}[\];]/.test(shape.slice(open + 1, at)) ? open : -1 }
  const literal = [...code.matchAll(new RegExp(`(["'\`])(?:public\\.)?${name}\\1`, 'g'))].map(m => asArgument(m.index))
  const sql =[...code.matchAll(new RegExp(`(?<![\\w.])(?:(?:${schema}|public)\\.)?${name}\\s*\\(`, 'g'))].map(m => m.index + m[0].length - 1)
  return [...literal.map(open => [open, closingParen(shape, open)]), ...sql.map(open => [open, closingParen(code, open)])]
    .filter(([a, b]) => a >= 0 && b > a)
}

// Edge、SQL 測試：fn 是切點以前就有的函式；比基準多的處數剛好是 count，而且呼叫它的範圍裡至少有這麼多處
function callAllowance(e, hits, { migrations, cutoff, baseline, sources }) {
  const existed = migrations.some(m => versionOf(m.file) <= cutoff && definitionOf(sourcesOf(m.file, m.text)[0].code, e.fn))
  if (!existed) return { errors: [`${e.fn} 不是既有的函式（切點 ${cutoff} 以前的 migration 沒有定義它）`] }
  const own = sources.find(s => s.file === e.file)
  if (!own) return { errors: ['掃描範圍裡沒有這個檔'] }
  const base = Object.values(baseline).reduce((n, b) => n + (b.rules?.R7?.[e.file] ?? 0), 0)
  const ranges = sourcesOf(own.file, own.text).flatMap(p => callRanges(p.code, e.fn))
  const inside = hits.filter(h => within(ranges)(h.index))
  const errors = [
    hits.length - base !== e.count && `count 寫 ${e.count}，這個檔實際比基準多 ${hits.length - base} 處，要相等`,
    inside.length < e.count && `呼叫 ${e.fn} 的範圍裡只有 ${inside.length} 處命中，不足 ${e.count} 處`,
  ].filter(Boolean)
  return { errors, allowed: errors.length ? [] : inside.slice(inside.length - e.count) }
}

/**
 * 套用清單。context：{ migrations: 全部 migration [{ file, text }], sources: 掃描的來源, cutoff, baseline: 各區基準 }
 * 回傳 { rest: 沒被放行的命中, errors: 清單的問題（有問題的條目不放行任何命中） }
 */
export function applyAllowances(entries, hits, context) {
  const results = entries.map((e, i) => {
    const shape = shapeErrors(e, i, entries)
    if (shape.length) return { e, errors: shape }
    const own = hits.filter(h => h.rule === 'R7' && h.file === e.file)
    const check = isMigration(e.file) ? redefinition : callAllowance
    return { e, ...check(e, own, context) }
  })
  const allowed = new Set(results.flatMap(r => r.allowed ?? []))
  const errors = results.flatMap(r => r.errors.map(m => `redefine.json ${r.e.file}（${r.e.fn}）：${m}`))
  return { rest: hits.filter(h => !allowed.has(h)), errors }
}
