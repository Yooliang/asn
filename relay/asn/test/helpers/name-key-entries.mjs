// 名字當鍵守門（#2479）的入口名單資料檔（entries.json）：允許值寫死在這裡、和 PR base 比不准換、呼叫處登記。
import { RULE_IDS } from './name-key-rules.mjs'

/** 三處入口各只准這一個值；資料檔要放別的值得先改這裡（走審查） */
export const ALLOWED_ENTRIES = Object.freeze({
  'rust.files': Object.freeze(['relay/asn/src-tauri/src/partner/resolve.rs']),
  'js.files': Object.freeze(['relay/asn/ui/lib/partner-id.mjs']),
  'sql.functions': Object.freeze(['relay.partner_resolve']),
})
const valueOf = (entries, key) => { const [group, field] = key.split('.'); return entries?.[group]?.[field] }

function checkLists(entries, fileExists) {
  const bad = []
  for (const [key, allowed] of Object.entries(ALLOWED_ENTRIES)) {
    const list = valueOf(entries, key)
    if (!Array.isArray(list)) { bad.push(`${key} 要是清單`); continue }
    if (list.length > 1) bad.push(`${key} 最多一個：換代號的程式在每個地方只集中一處`)
    for (const v of list) {
      if (!allowed.includes(v)) bad.push(`${key} 只准 ${allowed.join('、')}，現在是「${v}」`)
      else if (key.endsWith('.files') && !fileExists(v)) bad.push(`入口檔 ${v} 不存在`)
    }
  }
  if (!Array.isArray(entries.js?.functions)) bad.push('js.functions 要是清單')
  return bad
}

const pendingShape = p => Number.isInteger(p.pr) && RULE_IDS.includes(p.rule) && p.file && Number.isInteger(p.count) && p.count >= 0 && p.why
const callShape = (c, kinds) => c.file && c.fn && Number.isInteger(c.count) && c.count >= 1 && kinds.includes(c.kind) && c.why

/**
 * 入口名單資料檔：三個地方各最多一個入口、值要在允許清單內、列了的檔要存在；呼叫登記要寫類別（打字、寄信位址）與理由。
 * fileExists(從 repo 根算的路徑)
 */
export function checkEntries(entries, { fileExists }) {
  const bad = checkLists(entries, fileExists)
  if (!/^\d{14}$/.test(entries.migrationCutoff ?? '')) bad.push(`migrationCutoff（${entries.migrationCutoff}）要是 migration 的 14 碼版本號`)
  for (const p of entries.pending ?? []) if (!pendingShape(p)) bad.push(`pending 要有 pr、rule、file、count、why：${JSON.stringify(p)}`)
  const kinds = Object.keys(entries.kinds ?? {})
  if (kinds.join() !== 'typed,address') bad.push('名字入口只准兩類：typed（使用者打字）、address（寄信位址）')
  for (const c of entries.calls ?? []) if (!callShape(c, kinds)) bad.push(`呼叫登記要有 file、fn、count、kind（typed 或 address）、why：${JSON.stringify(c)}`)
  return bad
}

/** 和 PR base 比：base 已有的入口值、入口函式名不准拿掉或換掉；已登記呼叫的類別不准改 */
export function entriesChanges(base, head) {
  const lists = [...Object.keys(ALLOWED_ENTRIES), 'js.functions'].flatMap(key =>
    (valueOf(base, key) ?? []).filter(v => !(valueOf(head, key) ?? []).includes(v)).map(v => `${key}：base 的「${v}」被拿掉或換掉`))
  const callKey = c => `${c.file}｜${c.fn}`
  const baseCalls = base?.calls ?? []
  const calls = (head?.calls ?? []).filter(c => {
    const kinds = baseCalls.filter(b => callKey(b) === callKey(c)).map(b => b.kind)
    return kinds.length > 0 && !kinds.includes(c.kind)
  }).map(c => `calls：${callKey(c)} 的類別改成「${c.kind}」，和 base 登記的不同`)
  return [...lists, ...calls]
}

/** R8 的差異列：{ now, registered, message }。測試裡的呼叫（block 是 tests）免登記 */
export function callRows(registered, calls) {
  const live = calls.filter(c => c.block !== 'tests')
  const key = c => `${c.file}｜${c.fn}`
  const tally = list => list.reduce((m, c) => m.set(key(c), (m.get(key(c)) ?? 0) + (c.count ?? 1)), new Map())
  const reg = tally(registered)
  const now = tally(live.map(c => ({ file: c.file, fn: c.fn })))
  return [...new Set([...reg.keys(), ...now.keys()])].sort().filter(k => reg.get(k) !== now.get(k)).map(k => {
    const lines = live.filter(c => key(c) === k).map(c => `${c.file}:${c.line}`).join('、')
    return { registered: reg.get(k) ?? 0, now: now.get(k) ?? 0, message: `R8 ${k}：登記 ${reg.get(k) ?? 0} 處、實際 ${now.get(k) ?? 0} 處${lines ? `（${lines}）` : ''}` }
  })
}
/** R8：實際呼叫處要和登記一致（多了、少了都紅） */
export const diffCalls = (registered, calls) => callRows(registered, calls).map(r => r.message)
