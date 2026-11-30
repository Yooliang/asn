// 名字當鍵守門（#2479）的比對：命中 → 扣掉非夥伴名清單 → 和各區基準比；和 PR base 比只准減少。全是純函式。
import { RULE_IDS, ADVICE, RULES } from './name-key-rules.mjs'

const sortedObject = (obj, map = v => v) => Object.fromEntries(Object.keys(obj).sort().map(k => [k, map(obj[k])]))
const entryKey = e => `${e.rule}｜${e.file}｜${e.text}`
const titleOf = id => RULES.find(r => r.id === id)?.title ?? id

/**
 * 非夥伴名清單：每一條 { rule, file, text, count, reason }，命中行（去註解後）含 text 的最多放行 count 處。
 * 回傳 { rest: 沒被放行的命中, stale: 實際比 count 少的條目 }
 */
export function applyNotPartner(hits, entries) {
  const left = entries.map(e => e.count)
  const rest = hits.filter(h => {
    const i = entries.findIndex((e, k) => left[k] > 0 && e.rule === h.rule && e.file === h.file && h.text.includes(e.text))
    if (i < 0) return true
    left[i]--
    return false
  })
  const stale = entries.flatMap((e, i) => (left[i] > 0 ? [`${e.rule} ${e.file}「${e.text}」：清單寫 ${e.count} 處，實際只有 ${e.count - left[i]} 處`] : []))
  return { rest, stale }
}

/** 清單格式：規則認得、檔與文字有寫、處數是正整數、理由有寫、不重複 */
export function checkNotPartner(entries) {
  const bad = []
  const seen = new Set()
  for (const e of entries) {
    const where = `${e.rule} ${e.file}「${e.text}」`
    if (!RULE_IDS.includes(e.rule)) bad.push(`${where}：規則代號不認得`)
    if (!e.file || !e.text || e.text.trim().length < 5) bad.push(`${where}：要寫檔案路徑，以及至少 5 個字的程式片段`)
    if (!Number.isInteger(e.count) || e.count < 1) bad.push(`${where}：count 要是正整數`)
    if (!e.reason || e.reason.trim().length < 2) bad.push(`${where}：每一條都要寫理由`)
    if (seen.has(entryKey(e))) bad.push(`${where}：重複`)
    seen.add(entryKey(e))
  }
  return bad
}

/** 某一區的命中 → { 規則: { 檔: 處數 } } */
export function countBlock(hits, block) {
  const out = {}
  for (const h of hits) {
    if (h.block !== block) continue
    out[h.rule] ??= {}
    out[h.rule][h.file] = (out[h.rule][h.file] ?? 0) + 1
  }
  return sortedObject(out, files => sortedObject(files))
}

const flat = rules => new Map(Object.entries(rules ?? {}).flatMap(([r, files]) => Object.entries(files).map(([f, n]) => [`${r}\u0000${f}`, n])))

/** 回傳 { over: 比基準多的, under: 比基準少的 }，每筆 { rule, file, base, now } */
export function diffRules(baseRules, nowRules) {
  const base = flat(baseRules)
  const now = flat(nowRules)
  const row = k => { const [rule, file] = k.split('\u0000'); return { rule, file, base: base.get(k) ?? 0, now: now.get(k) ?? 0 } }
  const rows = [...new Set([...base.keys(), ...now.keys()])].sort().map(row)
  return { over: rows.filter(r => r.now > r.base), under: rows.filter(r => r.now < r.base) }
}

/**
 * 進行中 PR 預先登記的處數（資料檔 entries.json 的 pending）：某規則某檔現在剛好是登記的處數時，這一格當成和基準一致。
 * 只認「剛好等於」，不是範圍；和 base 比只准減少。回傳新的基準物件，不改原本的
 */
export function applyPending(baseRules, nowRules, pending = []) {
  return pending.reduce((rules, p) => ((nowRules[p.rule]?.[p.file] ?? 0) !== p.count || !(rules[p.rule]?.[p.file] > 0)
    ? rules
    : { ...rules, [p.rule]: { ...rules[p.rule], [p.file]: p.count } }), baseRules)
}
const pendingKey = p => `${p.rule}｜${p.file}｜${p.count}`
export const pendingGrowth = (basePending = [], headPending = []) => {
  const had = new Set(basePending.map(pendingKey))
  return headPending.filter(p => !had.has(pendingKey(p))).map(pendingKey)
}

/** 比基準多的訊息：哪條規則、哪個檔哪幾行、該怎麼改 */
export function overMessage(over, hits, block) {
  const parts = over.map(r => {
    const lines = [...new Set(hits.filter(h => h.block === block && h.rule === r.rule && h.file === r.file).map(h => `    ${r.file}:${h.line}  ${h.text.slice(0, 160)}`))]
    return `  ${r.rule}（${titleOf(r.rule)}）${r.file}：基準 ${r.base} 處、現在 ${r.now} 處（區塊 ${block}）。這個檔目前的命中：\n${lines.join('\n')}`
  })
  return `名字當鍵／拿名字找人的寫法變多了：\n${parts.join('\n')}\n怎麼改：${ADVICE}`
}
export const underMessage = (under, block) => `名字當鍵的寫法變少了（好事），基準沒跟著改（區塊 ${block}）：\n${under.map(r => `  ${r.rule} ${r.file}：基準 ${r.base}、現在 ${r.now}`).join('\n')}\n請跑 ASN_GOLDEN_UPDATE=1 node --test test/name-key-guard.test.mjs 代刪（只減不加）`

/** 只准減少的更新：基準與實際取小的，歸零的拿掉 */
export function shrinkRules(baseRules, nowRules) {
  const now = flat(nowRules)
  const out = {}
  for (const [k, b] of flat(baseRules)) {
    const n = Math.min(b, now.get(k) ?? 0)
    if (n < 1) continue
    const [rule, file] = k.split('\u0000')
    out[rule] ??= {}
    out[rule][file] = n
  }
  return sortedObject(out, files => sortedObject(files))
}
export const shrinkNotPartner = (entries, hits) => entries.flatMap(e => {
  const matched = hits.filter(h => h.rule === e.rule && h.file === e.file && h.text.includes(e.text)).length
  const count = Math.min(e.count, matched)
  return count > 0 ? [{ ...e, count }] : []
})

/** 和 PR base 比：head 的基準每一筆都不能比 base 多（base 沒記＝0）；base 上預先登記過的處數可以併進基準 */
export function rulesGrowth(baseRules, headRules, basePending = []) {
  const allowed = r => Math.max(r.base, ...basePending.filter(p => p.rule === r.rule && p.file === r.file && r.base > 0).map(p => p.count))
  return diffRules(baseRules, headRules).over.filter(r => r.now > allowed(r)).map(r => `${r.rule} ${r.file}：base ${r.base}、這張 PR 的基準 ${r.now}`)
}
export function notPartnerGrowth(baseEntries, headEntries) {
  const base = new Map(baseEntries.map(e => [entryKey(e), e.count]))
  return headEntries.filter(e => e.count > (base.get(entryKey(e)) ?? 0)).map(e => `${entryKey(e)}：base ${base.get(entryKey(e)) ?? 0}、這張 PR ${e.count}`)
}

/**
 * 入口名單資料檔：三個地方各最多一個入口；列了的檔要存在；呼叫登記要寫類別（打字、寄信位址）與理由。
 * fileExists(從 repo 根算的路徑)
 */
export function checkEntries(entries, { fileExists }) {
  const bad = []
  const lists = { 'rust.files': entries.rust?.files, 'js.files': entries.js?.files, 'sql.functions': entries.sql?.functions }
  for (const [k, v] of Object.entries(lists)) {
    if (!Array.isArray(v)) bad.push(`${k} 要是清單`)
    else if (v.length > 1) bad.push(`${k} 最多一個：換代號的程式在每個地方只集中一處`)
  }
  for (const f of [...(entries.rust?.files ?? []), ...(entries.js?.files ?? [])]) if (!fileExists(f)) bad.push(`入口檔 ${f} 不存在`)
  if ((entries.rust?.files ?? []).some(f => !f.endsWith('/partner/resolve.rs'))) bad.push('電腦版的入口只能是 partner/resolve.rs')
  if (!Array.isArray(entries.js?.functions)) bad.push('js.functions 要是清單')
  if (!/^\d{14}$/.test(entries.migrationCutoff ?? '')) bad.push(`migrationCutoff（${entries.migrationCutoff}）要是 migration 的 14 碼版本號`)
  for (const p of entries.pending ?? []) {
    if (!Number.isInteger(p.pr) || !RULE_IDS.includes(p.rule) || !p.file || !Number.isInteger(p.count) || p.count < 0 || !p.why) bad.push(`pending 要有 pr、rule、file、count、why：${JSON.stringify(p)}`)
  }
  const kinds = Object.keys(entries.kinds ?? {})
  if (kinds.join() !== 'typed,address') bad.push('名字入口只准兩類：typed（使用者打字）、address（寄信位址）')
  for (const c of entries.calls ?? []) {
    if (!c.file || !c.fn || !Number.isInteger(c.count) || c.count < 1 || !kinds.includes(c.kind) || !c.why) bad.push(`呼叫登記要有 file、fn、count、kind（typed 或 address）、why：${JSON.stringify(c)}`)
  }
  return bad
}

/** R8：實際呼叫處要和登記一致（多了、少了都紅） */
export function diffCalls(registered, calls) {
  const tally = list => list.reduce((m, c) => m.set(`${c.file}｜${c.fn}`, (m.get(`${c.file}｜${c.fn}`) ?? 0) + (c.count ?? 1)), new Map())
  const reg = tally(registered)
  const now = tally(calls.map(c => ({ file: c.file, fn: c.fn })))
  return [...new Set([...reg.keys(), ...now.keys()])].sort().filter(k => reg.get(k) !== now.get(k)).map(k => {
    const lines = calls.filter(c => `${c.file}｜${c.fn}` === k).map(c => `${c.file}:${c.line}`).join('、')
    return `R8 ${k}：登記 ${reg.get(k) ?? 0} 處、實際 ${now.get(k) ?? 0} 處${lines ? `（${lines}）` : ''}`
  })
}

// 一筆一行，方便看 diff
export const serializeBlock = (note, rules) => {
  const body = Object.entries(rules).map(([r, files]) => `  ${JSON.stringify(r)}: {\n${Object.entries(files).map(([f, n]) => `   ${JSON.stringify(f)}: ${n}`).join(',\n')}\n  }`)
  return `{\n "note": ${JSON.stringify(note)},\n "rules": {${body.length ? `\n${body.join(',\n')}\n ` : ''}}\n}\n`
}
export const serializeNotPartner = (note, entries) => `{\n "note": ${JSON.stringify(note)},\n "entries": [${entries.length ? `\n${entries.map(e => `  ${JSON.stringify(e)}`).join(',\n')}\n ` : ''}]\n}\n`
