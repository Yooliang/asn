// 名字當鍵守門（#2479）的比對：命中 → 扣掉非夥伴名清單 → 和各區基準比；和 PR base 比只准減少。全是純函式。
import { RULE_IDS, ADVICE, RULES } from './name-key-rules.mjs'

const sortedObject = (obj, map = v => v) => Object.fromEntries(Object.keys(obj).sort().map(k => [k, map(obj[k])]))
const entryKey = e => `${e.rule}｜${e.file}｜${e.text}`
const titleOf = id => RULES.find(r => r.id === id)?.title ?? id

/**
 * 非夥伴名清單：每一條 { rule, file, text, count, reason }，命中行（去註解後）含 text 的最多放行 count 處。
 * 回傳 { rest: 沒被放行的命中, stale: 實際比 count 少的條目, used: 照清單順序、每條實際放行幾處 }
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
  return { rest, stale, used: entries.map((e, i) => e.count - left[i]) }
}

const approved = (rule, file, text, count = 1, reason = '#3290 手機本次畫面授權綁節點與視窗名：只在記憶體、最長 600 秒、對不上只會多驗一次本人') => Object.freeze({ rule, file, text, count, reason })
const CONSENT_RS = 'app/src-tauri/src/device/consent.rs'
const CLOUD_NODE = 'plugins/cloud-agent/node/'
const CLOUD_REASON = '#5508 雲端代理後端只給名字、沒夥伴代號，搬家不改行為；待後端給代號後移除'
export const APPROVED_HITS = Object.freeze([
  approved('R2', CONSENT_RS, 'g.node == node && g.partner == partner'),
  approved('R5', CONSENT_RS, 'pub fn granted(&mut self, node: &str, partner: &str, now: Duration)'),
  approved('R5', CONSENT_RS, 'pub fn gate_start(&mut self, scope: Scope, node: &str, partner: &str,'),
  approved('R5', CONSENT_RS, 'pub fn gate_start(data_dir: &Path, scope: Scope, node: &str, partner: &str,'),
  approved('R5', CONSENT_RS, 'pub fn granted(node: &str, partner: &str) -> bool'),
  approved('R5', 'app/src-tauri/src/android/android.rs', 'pub fn term_view_remote_granted('),
  approved('R1', 'app/src-tauri/src/bridge/known/alias.rs', 'same_name(&a.to_lowercase(), &b.to_lowercase())', 1, '#2622 撞名比對（分序號時避開別位已在用的名字）不分大小寫：只為了不分到同名，不用來認人、不當鍵；alias 的比對一律問這個出口'),
  approved('R2', `${CLOUD_NODE}inbox.mjs`, "const list = mails.filter(m => m?.id && !seen.has(m.id) && seen.add(m.id)).filter(m => all || !done.has(m.id)).filter(m => !agent || owner(m) === agent)", 1, CLOUD_REASON),
  approved('R6', `${CLOUD_NODE}recv.mjs`, "log(`mail stored id=${m.id} from=${headText(m.from_node)}/${headText(m.from_agent)} expects_reply=${m.expects_reply ?? '?'}`)", 1, CLOUD_REASON),
  approved('R6', `${CLOUD_NODE}recv.mjs`, "const claim_key = crypto.createHash('sha256').update(`${cfg.node}/${name}`).digest('hex').slice(0, 32)", 1, CLOUD_REASON),
])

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
export const underMessage = (under, block) => `名字當鍵的寫法變少了（好事），基準沒跟著改（區塊 ${block}）：\n${under.map(r => `  ${r.rule} ${r.file}：基準 ${r.base}、現在 ${r.now}`).join('\n')}\n請跑 ASN_GOLDEN_UPDATE=1 node --test test/ui/name-key-guard.test.mjs 代刪（只減不加）`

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

/** 和 PR base 比：head 的基準比 base 多的列（base 沒記＝0）；base 上預先登記過的處數可以併進基準 */
export function grownRows(baseRules, headRules, basePending = []) {
  const allowed = r => Math.max(r.base, ...basePending.filter(p => p.rule === r.rule && p.file === r.file && r.base > 0).map(p => p.count))
  return diffRules(baseRules, headRules).over.filter(r => r.now > allowed(r))
}
export const growthMessage = r => `${r.rule} ${r.file}：base ${r.base}、這張 PR 的基準 ${r.now}`
export const rulesGrowth = (baseRules, headRules, basePending = []) => grownRows(baseRules, headRules, basePending).map(growthMessage)
export function notPartnerGrowth(baseEntries, headEntries, moves = []) {
  const base = new Map(baseEntries.map(e => [entryKey(e), e.count]))
  const head = new Map(headEntries.map(e => [entryKey(e), e.count]))
  // 搬檔（countOnly 的條目）：來源檔在 base 有同規則、同文字的條目，這張 PR 的來源檔少了多少，新位置就能多多少
  const freed = new Map()
  const freedOf = (rule, from, text) => {
    const key = `${rule}｜${from}｜${text}`
    if (!freed.has(key)) freed.set(key, Math.max(0, (base.get(key) ?? 0) - (head.get(key) ?? 0)))
    return key
  }
  return headEntries.flatMap(e => {
    const was = base.get(entryKey(e)) ?? 0
    let grown = e.count - was
    if (grown <= 0) return []
    for (const m of moves.filter(x => x.countOnly === true && x.to === e.file)) {
      const key = freedOf(e.rule, m.from, e.text)
      const take = Math.min(grown, freed.get(key))
      freed.set(key, freed.get(key) - take)
      grown -= take
    }
    return grown > 0 ? [`${entryKey(e)}：base ${was}、這張 PR ${e.count}`] : []
  })
}

/** 「少了」的處置：推 main 只警告（兩張 PR 各減一處，合併後不該讓 main 紅）；其他情況照紅 */
export const lagging = (messages, mainPush) => (mainPush ? { fail: [], warn: messages } : { fail: messages, warn: [] })

// 一筆一行，方便看 diff
export const serializeBlock = (note, rules) => {
  const body = Object.entries(rules).map(([r, files]) => `  ${JSON.stringify(r)}: {\n${Object.entries(files).map(([f, n]) => `   ${JSON.stringify(f)}: ${n}`).join(',\n')}\n  }`)
  return `{\n "note": ${JSON.stringify(note)},\n "rules": {${body.length ? `\n${body.join(',\n')}\n ` : ''}}\n}\n`
}
export const serializeNotPartner = (note, entries) => `{\n "note": ${JSON.stringify(note)},\n "entries": [${entries.length ? `\n${entries.map(e => `  ${JSON.stringify(e)}`).join(',\n')}\n ` : ''}]\n}\n`
