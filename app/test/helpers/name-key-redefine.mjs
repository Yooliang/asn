// 名字當鍵守門（#2479）的函式重定義放行清單（name-key-baseline/redefine.json）。全是純函式，條件全由機器檢查。
// 兩種條目同一個格式 { file, fn: "schema.函式", count, reason, task: "E2" }，一個檔的同一支函式一條：
//  - migration：重新定義切點以前就存在、參數帶名字的函式。
//  - Edge 函式與 SQL 測試：多出來的命中只能是呼叫既有函式時傳的參數（判斷見 name-key-calls.mjs）。
import { findR7 } from './name-key-rules.mjs'
import { sqlDefinitions, sqlDrops, signatureOf } from './name-key-sql.mjs'
import { callParamHits } from './name-key-calls.mjs'
import { isNameParam } from './name-key-words.mjs'
import { MIGRATIONS, sourcesOf, versionOf } from './name-key-scan.mjs'

export const REMOVE_TASK = 'E2'
const isMigration = f => f.startsWith(MIGRATIONS) && f.endsWith('.sql')
const isCaller = f => /^supabase\/functions\/.+\.ts$/.test(f) || /^supabase\/test\/\w+_sql\.test\.mjs$/.test(f)
const within = ranges => index => ranges.some(([a, b]) => index >= a && index < b)
const codeOf = source => sourcesOf(source.file, source.text)[0].code

const shapeErrors = (e, i, all) => [
  !(e.file && /^[a-z_]+\.\w+$/.test(e.fn ?? '')) && '要寫 file，fn 要寫成「schema.函式」',
  !(Number.isInteger(e.count) && e.count >= 1) && 'count 要是正整數',
  !(e.reason && e.reason.trim().length >= 2) && '要寫 reason（理由）',
  e.task !== REMOVE_TASK && `task 要寫移除任務 ${REMOVE_TASK}`,
  all.findIndex(o => o.file === e.file && o.fn === e.fn) !== i && '一個檔的同一支函式只能有一條',
  !(isMigration(e.file ?? '') || isCaller(e.file ?? '')) && 'file 只能是 migration、supabase/functions 底下的 .ts、或 supabase/test/ 的 *_sql.test.mjs',
].filter(Boolean)

/** 一個 SQL 檔裡函式 fn 的每一份定義：範圍、簽名、參數名、輸入參數與名字類參數（名字加型別）、本體範圍內的 R7 命中數 */
export function definitionsOf(code, fn) {
  const found = sqlDefinitions(code, fn)
  const r7 = found.length ? findR7(code) : []
  return found.map(({ range, params }) => ({
    range,
    signature: signatureOf(params),
    params: params.filter(p => p.name).map(p => p.name),
    inputs: params.filter(p => !p.out).map(p => `${p.name ?? ''} ${p.type}`),
    names: params.filter(p => p.name && isNameParam(p.name)).map(p => `${p.name} ${p.type}`),
    hits: r7.filter(within([range])).length,
  }))
}

/** 版本號小於 before 的 migration 裡，最後定義 fn 的那一支：{ file, defs }；沒有回 null */
export function previousDefinition(migrations, fn, before) {
  const older = migrations.filter(m => versionOf(m.file) < before).sort((a, b) => versionOf(a.file).localeCompare(versionOf(b.file)))
  for (let i = older.length - 1; i >= 0; i--) {
    const defs = definitionsOf(codeOf(older[i]), fn)
    if (defs.length) return { file: older[i].file, defs }
  }
  return null
}

// ── 固定改名檔的動態改名（領隊 11-30 裁定）──
// 只認這一支檔照自己的 VALUES 清單把 irori_relay_* 改名成 asn_relay_*；別的檔（含要放行的那一支）寫的動態改名一律不認
const RENAME_MIGRATION = `${MIGRATIONS}20261023040000_asn_relay_rename.sql`
const RENAMED_FN = /^public\.asn_relay_(\w+)$/
const RENAME_LIST = /\(\s*values([\s\S]*?)\)\s*as\s+t\s*\(\s*old_name\s*,\s*ident\s*\)/i
const RENAME_ROW = /\(\s*'(\w+)'\s*,\s*'([^']*)'\s*\)/g
const identSignature = ident => signatureOf(sqlDefinitions(`create function f(${ident})`, 'f')[0].params)
// 任何一個 drop function 敘述提到這個名字（寫在 do 區塊或字串裡的也算）
const dropsName = (code, name) => (code.replace(/"/g, '').match(/(?<![\w$])drop\s+(?:function|routine)(?![\w$])[^;]*/gi) ?? [])
  .some(statement => new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'i').test(statement))

/**
 * fn 是改名檔改出來的新名字時，版本號 at 的 migration 要比的前一版：舊名在改名檔之前最後的定義 { file, defs }。
 * 條件不符回 { reason }；fn 不是 public.asn_relay_* 回 null
 */
function renamedDefinition(migrations, fn, at) {
  const suffix = RENAMED_FN.exec(fn)?.[1]
  if (!suffix) return null
  const [oldName, newName] = [`irori_relay_${suffix}`, `asn_relay_${suffix}`]
  const renamedAt = versionOf(RENAME_MIGRATION)
  const rename = migrations.find(m => m.file === RENAME_MIGRATION)
  if (!rename || renamedAt >= at) return { reason: `更早的 migration 沒有固定的改名檔 ${RENAME_MIGRATION}` }
  const rows = [...(RENAME_LIST.exec(codeOf(rename))?.[1] ?? '').matchAll(RENAME_ROW)]
  const listed = rows.filter(r => r[1] === oldName).map(r => identSignature(r[2]))
  if (!listed.length) return { reason: `舊名 ${oldName} 不在改名檔的清單裡` }
  const prev = previousDefinition(migrations, `public.${oldName}`, renamedAt)
  const defs = prev?.defs.filter(d => listed.includes(d.signature)) ?? []
  if (!defs.length) return { reason: `改名檔之前找不到清單簽名的 public.${oldName} 定義（改名鏈斷了）` }
  // 舊名只看到改名檔為止（之後刪舊名包裝不影響本體）；新名一路看到要放行的這一支
  const dropped = migrations.find(m => (versionOf(m.file) <= renamedAt && dropsName(codeOf(m), oldName)) ||
    (versionOf(m.file) <= at && dropsName(codeOf(m), newName)))
  if (dropped) return { reason: `改名鏈上被 drop 過（${dropped.file}）` }
  return { file: `${prev.file}，經 ${RENAME_MIGRATION} 改名`, defs }
}

// 這份定義能不能接手舊定義 old：同一支裡先 drop 了它、舊的輸入參數全留著、名字類參數完全相同（只多非名字參數）
const canReplace = (now, old, drops) =>
  drops.some(d => d.signature === old.signature && d.index < now.range[0]) &&
  old.inputs.every(p => now.inputs.includes(p)) &&
  old.names.length === now.names.length && old.names.every(n => now.names.includes(n))

/**
 * 每份新定義配到前一版的哪一份（配不到是 null）。一份舊定義最多配一份新定義：
 * 簽名相同的先配；剩下的才接手 drop 掉、而且同一支裡沒有照原簽名建回的舊定義
 */
function pairDefinitions(now, prev, drops) {
  const taken = new Set()
  const take = old => {
    if (!old || taken.has(old)) return null
    taken.add(old)
    return old
  }
  const same = now.map(d => take(prev.defs.find(o => o.signature === d.signature)))
  const rebuilt = new Set(now.map(d => d.signature))
  const free = d => prev.defs.find(o => !taken.has(o) && !rebuilt.has(o.signature) && canReplace(d, o, drops))
  return now.map((d, i) => same[i] ?? take(free(d)))
}

// 新的一份定義對配到的舊定義：要配得到、名字類參數不多出來、命中數不超過
function compareDefinition(now, old, prev) {
  if (!old) return [`簽名 (${now.signature}) 對不到前一版（${prev.file}）還沒被接手的定義：新的多載不算重定義（要算的話：同一支裡先 drop 舊簽名、不照原簽名建回、名字類參數完全相同、只多非名字參數；一個舊簽名只能接一份）`]
  const added = now.names.filter(n => !old.names.includes(n))
  return [
    added.length > 0 && `名字類參數 ${added.join('、')} 不在舊簽名（${prev.file}）裡`,
    now.hits > old.hits && `新定義命中 ${now.hits} 處，超過前一版（${prev.file}）的 ${old.hits} 處`,
  ].filter(Boolean)
}

// migration 的一條：更早已有該函式、這支函式裡的命中數等於 count、每一份定義都符合前一版
function redefinition(e, hits, own, { migrations, cutoff }) {
  if (versionOf(e.file) <= cutoff) return { errors: [`migration 版本號要大於切點 ${cutoff}`] }
  if (!own) return { errors: ['找不到這個 migration'] }
  const now = definitionsOf(codeOf(own), e.fn)
  if (!now.length) return { errors: [`這個檔沒有定義 ${e.fn}`] }
  const direct = previousDefinition(migrations, e.fn, versionOf(e.file))
  const prev = direct ?? renamedDefinition(migrations, e.fn, versionOf(e.file))
  if (!prev?.defs) return { errors: [`更早的 migration 沒有 ${e.fn}：只能重新定義已經存在的函式${prev ? `（改名放行不適用：${prev.reason}）` : ''}`] }
  const inside = hits.filter(h => within(now.map(d => d.range))(h.index))
  // 經改名找到的前一版只認簽名相同，不接手 drop
  const paired = pairDefinitions(now, prev, direct ? sqlDrops(codeOf(own), e.fn) : [])
  const errors = [
    inside.length !== e.count && `count 寫 ${e.count}，${e.fn} 裡實際命中 ${inside.length} 處，要相等`,
    ...now.flatMap((d, i) => compareDefinition(d, paired[i], prev)),
  ].filter(Boolean)
  return { errors, allowed: errors.length ? [] : inside }
}

// 同一支 migration 的各條合起來要蓋住它的每一處命中；有沒蓋到的，這個檔的條目全部不放行
function judgeMigration(group, hits, context) {
  const own = context.migrations.find(m => m.file === group[0].file)
  const ranges = own ? group.flatMap(e => definitionsOf(codeOf(own), e.fn).map(d => d.range)) : []
  const outside = own ? hits.filter(h => !within(ranges)(h.index)) : []
  const missed = outside.length ? [`有命中在 ${group.map(e => e.fn).join('、')} 之外（第 ${outside.map(h => h.line).join('、')} 行）`] : []
  const results = group.map(e => {
    const r = redefinition(e, hits, own, context)
    return { e, errors: [...r.errors, ...missed], allowed: missed.length ? [] : r.allowed }
  })
  return { results, lag: [] }
}

// 切點以前最後定義 fn 的那一版的參數名；沒定義過回 null
function existingParams(e, { migrations, cutoff }) {
  const prev = previousDefinition(migrations.filter(m => versionOf(m.file) <= cutoff), e.fn, '~')
  return prev && prev.defs.flatMap(d => d.params)
}

// 比基準多的處數依序分給各條：每條最多 count 處，而且只能拿呼叫自己那支函式的命中
function allot(claims, extra) {
  return claims.reduce(({ left, taken }, { e, mine }) => {
    const n = Math.min(e.count, mine.length, left)
    return { left: left - n, taken: [...taken, { e, allowed: mine.slice(mine.length - n) }] }
  }, { left: extra, taken: [] })
}

/**
 * Edge、SQL 測試的一個檔：各條處數加起來解釋得了「比基準多的處數」。
 * 多出來的（沒有一條解釋得了）是錯誤；比登記的少是 lag（別的改動合併後會自然發生，推 main 只警告）
 */
function judgeCalls(group, hits, context) {
  const { file } = group[0]
  const own = context.sources.find(s => s.file === file)
  const claims = group.map(e => {
    const params = existingParams(e, context)
    if (!params) return { e, mine: [], errors: [`${e.fn} 不是既有的函式（切點 ${context.cutoff} 以前的 migration 沒有定義它）`] }
    return { e, errors: [], mine: own ? sourcesOf(file, own.text).flatMap(p => callParamHits(p.code, { file, fn: e.fn, params }, hits)) : [] }
  })
  const base = Object.values(context.baseline).reduce((n, b) => n + (b.rules?.R7?.[file] ?? 0), 0)
  const extra = Math.max(0, hits.length - base)
  const { left, taken } = allot(claims, extra)
  const more = left > 0 ? [`這個檔比基準多 ${extra} 處，有 ${left} 處不在登記的呼叫參數裡（或超過 count）`] : []
  const failed = more.length > 0 || claims.some(c => c.errors.length > 0)
  const results = claims.map(({ e, errors }, i) => ({ e, errors: [...errors, ...more], allowed: failed ? [] : taken[i].allowed }))
  const lag = failed ? [] : taken.filter(t => t.allowed.length < t.e.count)
    .map(t => `redefine.json ${file}（${t.e.fn}）：count 寫 ${t.e.count}，實際只比基準多 ${t.allowed.length} 處`)
  return { results, lag }
}

// 一條登記蓋得到的命中（不看區塊基準）：migration 是函式範圍裡的，呼叫是直接傳給那支函式的參數
function coveredBy(e, source, hits, context) {
  if (isMigration(e.file)) return hits.filter(h => within(definitionsOf(codeOf(source), e.fn).map(d => d.range))(h.index))
  const params = existingParams(e, context)
  if (!params) return []
  return sourcesOf(e.file, source.text).flatMap(p => callParamHits(p.code, { file: e.file, fn: e.fn, params }, hits))
}

/**
 * 清單登記放行的那幾處（每條最多 count 處，格式不符的條目不算）。和 PR base 比時，base 上的這些命中不算進實際處數。
 * context：{ sources: 這批命中的來源, migrations, cutoff }
 */
export function registeredHits(entries, hits, context) {
  return entries.filter((e, i) => !shapeErrors(e, i, entries).length).reduce((taken, e) => {
    const source = context.sources.find(s => s.file === e.file)
    if (!source) return taken
    const own = hits.filter(h => h.rule === 'R7' && h.file === e.file && !taken.has(h))
    return new Set([...taken, ...coveredBy(e, source, own, context).slice(-e.count)])
  }, new Set())
}

const message = (e, m) => `redefine.json ${e.file}（${e.fn}）：${m}`

/**
 * 套用清單。context：{ migrations: 全部 migration [{ file, text }], sources: 掃描的來源, cutoff, baseline: 各區基準 }
 * 回傳 { rest: 沒被放行的命中, errors: 清單的問題（有問題的條目不放行任何命中）, lag: 比登記的少 }
 */
export function applyAllowances(entries, hits, context) {
  const checked = entries.map((e, i) => ({ e, errors: shapeErrors(e, i, entries) }))
  const valid = checked.filter(c => !c.errors.length).map(c => c.e)
  const judged = [...new Set(valid.map(e => e.file))].map(file => {
    const group = valid.filter(e => e.file === file)
    const own = hits.filter(h => h.rule === 'R7' && h.file === file)
    return (isMigration(file) ? judgeMigration : judgeCalls)(group, own, context)
  })
  const results = [...checked.filter(c => c.errors.length), ...judged.flatMap(j => j.results)]
  const allowed = new Set(results.flatMap(r => r.allowed ?? []))
  return {
    rest: hits.filter(h => !allowed.has(h)),
    errors: results.flatMap(r => r.errors.map(m => message(r.e, m))),
    lag: judged.flatMap(j => j.lag),
  }
}
