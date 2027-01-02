// 守門：地基清單（docs/地基清單.md）不過期（開發紀律第零節第 3 條、第九之一節第 3 條）。
// 由來：擁有者 2026-11-30 交代把地基清單放進 repo。清單本身也是一張盤點表，沒有守門的清單過幾天就不能信，所以這支逐列檢查：
//   ①「守門」欄寫的每個測試檔都真的存在（反引號路徑；只寫檔名的要能在 repo 裡找到唯一一個，找不到或有好幾個就紅、要求寫完整路徑）
//   ②「規則在」欄寫的每份文件都真的存在（寫「—」表示規則還沒寫進任何文件）
//   ③「狀態」欄只能是：完成、大半、一半、剛開始、未開工
//   ④「單號」欄每個都是 #數字，沒有單就寫「—」
//   ⑤ 表頭固定十欄、每列十欄、沒有空格子、地基名稱不重複、整份至少 30 列（防整段被截掉）
//   ⑥ 守門欄不是「無」開頭的，至少要有一個反引號路徑（寫了「機器擋」卻沒指出是哪支，就是騙人）
// 檢查核心是純函式 checkList(文字, 查檔函式, 依檔名找檔函式)；後面幾支是還原驗證：把假的小表故意改壞，確認每一種都抓得到。
// 只讀檔、不連網、只用 node 內建模組。表裡其他欄（還剩什麼、下一步…）是給人讀的，這裡不檢查內容。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const DOC = 'docs/地基清單.md'

export const HEADER = ['地基', '統一的是什麼', '單號', '狀態', '停滯自', '守門', '規則在', '負責', '還剩什麼', '下一步']
export const STATUSES = ['完成', '大半', '一半', '剛開始', '未開工']
export const MIN_ROWS = 30
export const NO = '無'
export const NONE = '—'
const [NAME, , TICKETS, STATUS, , GUARD, RULES] = [0, 1, 2, 3, 4, 5, 6]
const SKIP_DIRS = new Set(['node_modules', '.git', 'target', 'dist', 'gen'])

/** 表格的一行切成各欄：反引號裡的直線、前面有反斜線的直線都不算分隔 */
export function splitRow(line) {
  const cells = []
  let cur = ''
  let inCode = false
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\' && body[i + 1] === '|') { cur += '|'; i++; continue }
    if (c === '`') inCode = !inCode
    if (c === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue }
    cur += c
  }
  cells.push(cur.trim())
  return cells
}

/** 找出所有表頭等於 HEADER 的表（每個小節一張），回 { tables, rows: [{ line, cells }] } */
export function parseList(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n')
  const want = HEADER.join('\u0000')
  const rows = []
  let tables = 0
  for (let h = 0; h < lines.length; h++) {
    if (!lines[h].trim().startsWith('|') || splitRow(lines[h]).join('\u0000') !== want) continue
    tables++
    for (let i = h + 2; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push({ line: i + 1, cells: splitRow(lines[i]) })
  }
  return { tables, rows }
}

/** 一格裡所有用反引號包起來的字 */
export const ticked = cell => [...String(cell).matchAll(/`([^`]+)`/g)].map(m => m[1])
/** 長得像 repo 內路徑或檔名：有斜線或句點，而且沒有空白 */
export const isPathLike = s => /[/.]/.test(s) && !/\s/.test(s)
export const isNameLike = s => /^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*(\(\)|!)?$/.test(s)
const pathsIn = cell => ticked(cell).filter(isPathLike)
const wellFormed = p => !path.isAbsolute(p) && !p.includes('\\') && !p.split('/').includes('..') && !p.startsWith('./')
const startsWithWord = (cell, word) => cell === word || new RegExp(`^${word}[（(；;，,。：:\\s]`).test(cell)
/** 單號格：「—」，或一個以上 #數字，用「、」分開 */
export const ticketsOk = cell => cell === NONE || /^#\d+(、#\d+)*$/.test(cell)

const existsInRepo = p => fs.existsSync(path.join(ROOT, p))
let fileIndex = null
/** 依檔名找 repo 裡所有同名檔（相對路徑）；第一次用到才掃一遍 */
function findByNameInRepo(name) {
  if (!fileIndex) {
    fileIndex = new Map()
    const walk = dir => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(dir ? `${dir}/${e.name}` : e.name) } else {
          const list = fileIndex.get(e.name) ?? []
          list.push(dir ? `${dir}/${e.name}` : e.name)
          fileIndex.set(e.name, list)
        }
      }
    }
    walk('')
  }
  return fileIndex.get(name) ?? []
}

/**
 * 檢查整份清單，回 [{ kind, line, msg }]；沒有問題回空陣列。
 * kind：table（找不到表）、rows（列數不夠）、cols（欄數不對）、empty（有空格子）、dup（地基重複）、
 *       ticket（單號寫法不對）、status（狀態不是五種之一）、guard（守門欄沒寫路徑也不是「無」）、
 *       rule（規則在欄沒寫路徑也不是「—」或「無」）、missing（路徑不存在或寫法不對、檔名找不到唯一一個）、
 *       token（反引號裡的東西看不懂）
 */
export function checkList(md, exists = existsInRepo, findByName = findByNameInRepo) {
  const errs = []
  const add = (kind, line, msg) => errs.push({ kind, line, msg })
  const { tables, rows } = parseList(md)
  if (tables === 0) { add('table', 0, `找不到表頭是「${HEADER.join('｜')}」的表（欄位名稱與順序是固定的）`); return errs }
  if (rows.length < MIN_ROWS) add('rows', 0, `清單只有 ${rows.length} 列，至少要 ${MIN_ROWS} 列（整段被截掉了？）`)
  const seen = new Map()
  const checkPath = (where, col, p, line) => {
    if (!p.includes('/')) {
      const hits = findByName(p)
      if (hits.length === 0) add('missing', line, `${where}的「${HEADER[col]}」：\`${p}\` 找不到這個檔案`)
      else if (hits.length > 1) add('missing', line, `${where}的「${HEADER[col]}」：\`${p}\` 有 ${hits.length} 個同名檔，請寫完整路徑（從 repo 根目錄起算）`)
    } else if (!wellFormed(p)) add('missing', line, `${where}的「${HEADER[col]}」：\`${p}\` 要寫成從 repo 根目錄起算的相對路徑`)
    else if (!exists(p)) add('missing', line, `${where}的「${HEADER[col]}」：\`${p}\` 不存在`)
  }
  for (const { line, cells } of rows) {
    const where = `第 ${line} 行「${cells[NAME] ?? ''}」`
    if (cells.length !== HEADER.length) { add('cols', line, `${where}有 ${cells.length} 欄，要正好 ${HEADER.length} 欄（格子裡要寫直線請放進反引號）`); continue }
    cells.forEach((c, i) => { if (!c) add('empty', line, `${where}的「${HEADER[i]}」是空的`) })
    const key = cells[NAME].replace(/\s+/g, '')
    if (seen.has(key)) add('dup', line, `${where}和第 ${seen.get(key)} 行重複：同一個地基只能有一列`)
    else seen.set(key, line)
    if (cells[TICKETS] && !ticketsOk(cells[TICKETS])) add('ticket', line, `${where}的「單號」是「${cells[TICKETS]}」：只能寫 #數字（多個用「、」分開），沒有單寫「${NONE}」`)
    if (cells[STATUS] && !STATUSES.includes(cells[STATUS])) add('status', line, `${where}的「狀態」是「${cells[STATUS]}」：只能是 ${STATUSES.join('、')}`)
    for (const col of [GUARD, RULES]) {
      for (const t of ticked(cells[col])) {
        if (isPathLike(t)) checkPath(where, col, t, line)
        else if (!isNameLike(t)) add('token', line, `${where}的「${HEADER[col]}」：\`${t}\` 看不出是路徑還是函式名`)
      }
    }
    if (cells[GUARD] && !startsWithWord(cells[GUARD], NO) && pathsIn(cells[GUARD]).length === 0) add('guard', line, `${where}的「守門」要嘛以「${NO}」開頭說明沒有守門，要嘛用反引號寫出守門檔案的路徑`)
    if (cells[RULES] && cells[RULES] !== NONE && !startsWithWord(cells[RULES], NO) && pathsIn(cells[RULES]).length === 0) add('rule', line, `${where}的「規則在」要嘛寫「${NONE}」，要嘛用反引號寫出規則文件的路徑`)
  }
  return errs
}

const fmt = errs => errs.map(e => `  ${e.msg}`).join('\n')
const of = (errs, ...kinds) => errs.filter(e => kinds.includes(e.kind))
const colOf = (errs, col) => errs.filter(e => e.msg.includes(`的「${HEADER[col]}」`))

const doc = fs.existsSync(path.join(ROOT, DOC)) ? fs.readFileSync(path.join(ROOT, DOC), 'utf8').replace(/\r\n/g, '\n') : ''
const real = checkList(doc)
const list = parseList(doc)

test('解析清單：每個小節的表頭固定十欄，整份至少 30 列，每列欄數正確、沒有空格子、地基不重複', () => {
  assert.ok(doc, `找不到 ${DOC}`)
  const bad = of(real, 'table', 'rows', 'cols', 'empty', 'dup')
  assert.equal(bad.length, 0, `\n${fmt(bad)}`)
  assert.ok(list.tables >= 5, `表只有 ${list.tables} 張，小節被截掉了？`)
  for (const r of list.rows) assert.equal(r.cells.length, HEADER.length)
})

test('「守門」欄：每個反引號寫的測試檔都存在；不是「無」開頭的，至少寫一個路徑', () => {
  const bad = [...of(real, 'guard'), ...colOf(of(real, 'missing'), GUARD)]
  assert.equal(bad.length, 0, `守門改名了就一起改這份清單；守門真的拿掉了，就把這欄改成「無：原因」：\n${fmt(bad)}`)
  // 防假綠：真的有寫守門路徑的列夠多，解析沒有壞
  assert.ok(list.rows.filter(r => pathsIn(r.cells[GUARD]).length > 0).length >= 20, '寫了守門路徑的列不到 20 列，解析是不是壞了？')
})

test('「規則在」欄：寫的每份文件都存在（沒有規則文件寫「—」）', () => {
  const bad = [...of(real, 'rule'), ...colOf(of(real, 'missing'), RULES)]
  assert.equal(bad.length, 0, `規則文件改名了就一起改這份清單：\n${fmt(bad)}`)
  assert.ok(list.rows.filter(r => pathsIn(r.cells[RULES]).length > 0).length >= 20, '寫了規則文件路徑的列不到 20 列，解析是不是壞了？')
})

test('「狀態」欄只能是 完成、大半、一半、剛開始、未開工', () => {
  const bad = of(real, 'status')
  assert.equal(bad.length, 0, `\n${fmt(bad)}`)
  assert.deepEqual(STATUSES, ['完成', '大半', '一半', '剛開始', '未開工'])
  for (const r of list.rows) assert.ok(STATUSES.includes(r.cells[STATUS]), `「${r.cells[NAME]}」的狀態是「${r.cells[STATUS]}」`)
})

test('「單號」欄每個都是 #數字，沒有單寫「—」', () => {
  const bad = of(real, 'ticket')
  assert.equal(bad.length, 0, `\n${fmt(bad)}`)
  for (const r of list.rows) assert.ok(ticketsOk(r.cells[TICKETS]), `「${r.cells[NAME]}」的單號是「${r.cells[TICKETS]}」`)
})

test('#9679「回報鏡寫匯流排」列寫實際狀態：PR #2596 已合併，不寫開著或下一步合它', () => {
  const rows = list.rows.filter(r => r.cells[NAME].startsWith('回報鏡寫匯流排'))
  assert.equal(rows.length, 1, '「回報鏡寫匯流排」要正好一列')
  const row = rows[0].cells.join(' ')
  for (const stale of ['PR #2596）開著', 'PR #2596 審查中', '合 #2596']) assert.ok(!row.includes(stale), `這一列還寫著過期的「${stale}」`)
  for (const current of ['PR #2596 於 2026-11-30 合併', 'acct_report', '一台多視窗互相覆蓋']) assert.ok(row.includes(current), `這一列少了「${current}」`)
})

test('反引號只包路徑、檔名或函式名（看不懂的不會被悄悄略過）', () => {
  assert.equal(of(real, 'token').length, 0, `\n${fmt(of(real, 'token'))}`)
  assert.equal(isPathLike('app/test/x.test.mjs'), true)
  assert.equal(isPathLike('x.test.mjs'), true)
  assert.equal(isPathLike('invoke'), false)
  assert.equal(isNameLike('invoke'), true)
  assert.equal(isNameLike('兩個 字'), false)
})

// ---- 還原驗證：用假的小表，把每一種壞法都做一遍，確認抓得到 ----
const GOOD = { name: '甲', tickets: '#1、#2', status: '一半', guard: '機器擋：`a/b.test.mjs`', rules: '`docs/x.md`' }
const rowText = (o = {}) => {
  const r = { ...GOOD, ...o }
  return `| ${r.name} | 統一 | ${r.tickets} | ${r.status} | — | ${r.guard} | ${r.rules} | 未指定 | 還剩 | 下一步 |`
}
const sheet = (...rows) => `# 清單\n\n## 畫面\n\n| ${HEADER.join(' | ')} |\n|${HEADER.map(() => '---').join('|')}|\n${rows.join('\n')}\n`
const fakeExists = p => ['a/b.test.mjs', 'docs/x.md'].includes(p)
const fakeFind = name => ({ 'b.test.mjs': ['a/b.test.mjs'], 'dup.mjs': ['p/dup.mjs', 'q/dup.mjs'] })[name] ?? []
const run = text => checkList(text, fakeExists, fakeFind)
const kindsOf = text => new Set(run(text).map(e => e.kind))
// 清單列數不夠的檢查另外處理：假表只有幾列，所以把 rows 以外的結果拿出來看
const withoutRows = text => run(text).filter(e => e.kind !== 'rows')

test('還原驗證：好的假表是乾淨的（只有列數不夠這一條）', () => {
  const errs = run(sheet(rowText(), rowText({ name: '乙' })))
  assert.deepEqual(errs.map(e => e.kind), ['rows'])
  assert.deepEqual(withoutRows(sheet(rowText({ tickets: '—', rules: '—' }), rowText({ name: '乙', guard: '無：規劃中', rules: '無' }))), [])
})

test('還原驗證：守門欄寫不存在的測試檔、檔名找不到、同名檔不只一個，都會紅', () => {
  assert.ok(kindsOf(sheet(rowText({ guard: '機器擋：`a/不存在.test.mjs`' }))).has('missing'))
  assert.ok(kindsOf(sheet(rowText({ guard: '機器擋：`找不到.test.mjs`' }))).has('missing'))
  const ambiguous = withoutRows(sheet(rowText({ guard: '機器擋：`dup.mjs`' })))
  assert.equal(ambiguous.length, 1)
  assert.match(ambiguous[0].msg, /完整路徑/)
  assert.deepEqual(withoutRows(sheet(rowText({ guard: '機器擋：`b.test.mjs`' }))), [], '只寫檔名但全 repo 只有一個，可以過')
  assert.ok(kindsOf(sheet(rowText({ guard: '機器擋：`../外面.mjs`' }))).has('missing'), '往上跳出 repo 的路徑不收')
  assert.ok(kindsOf(sheet(rowText({ guard: '機器擋：寫了字沒寫路徑' }))).has('guard'))
  assert.ok(!kindsOf(sheet(rowText({ guard: '無：還沒寫' }))).has('guard'), '「無：…」是合法寫法')
})

test('還原驗證：規則在欄寫不存在的文件、只寫字沒路徑，都會紅；「—」與「無」合法', () => {
  assert.ok(kindsOf(sheet(rowText({ rules: '`docs/不存在.md`' }))).has('missing'))
  assert.ok(kindsOf(sheet(rowText({ rules: '看開發紀律' }))).has('rule'))
  assert.ok(!kindsOf(sheet(rowText({ rules: '—' }))).has('rule'))
  assert.ok(!kindsOf(sheet(rowText({ rules: '無' }))).has('rule'))
})

test('還原驗證：狀態寫了五種以外的字、單號寫法不對，都會紅', () => {
  for (const bad of ['進行中', '完成了', '大半（約 8 成）', '']) assert.ok(kindsOf(sheet(rowText({ status: bad }))).size > 0, `狀態「${bad}」要紅`)
  for (const s of STATUSES) assert.ok(!kindsOf(sheet(rowText({ status: s }))).has('status'), s)
  assert.ok(kindsOf(sheet(rowText({ status: '進行中' }))).has('status'))
  for (const bad of ['1763', '#abc', '#1, #2', '#1763 等', '無']) assert.ok(kindsOf(sheet(rowText({ tickets: bad }))).has('ticket'), `單號「${bad}」要紅`)
  for (const ok of ['—', '#1', '#1、#22、#333']) assert.ok(!kindsOf(sheet(rowText({ tickets: ok }))).has('ticket'), ok)
})

test('還原驗證：少一欄、空格子、地基重複、整張表不見、表被截短，都會紅', () => {
  assert.ok(kindsOf(sheet(rowText().replace(' | 下一步 |', ' |'))).has('cols'))
  assert.ok(kindsOf(sheet(rowText().replace('| 未指定 |', '|  |'))).has('empty'))
  assert.ok(kindsOf(sheet(rowText(), rowText())).has('dup'))
  assert.deepEqual([...kindsOf('# 地基清單\n\n這裡沒有表。\n')], ['table'])
  assert.ok(kindsOf(sheet(rowText())).has('rows'), '列數不到 30 要紅')
  const many = Array.from({ length: MIN_ROWS }, (_, i) => rowText({ name: `地基${i}` }))
  assert.deepEqual(run(sheet(...many)), [], `${MIN_ROWS} 列的乾淨表不該紅`)
})

test('還原驗證：真的清單，查檔函式一律回「不存在」時，每一列的守門與規則文件都會被點名', () => {
  const none = checkList(doc, () => false, () => [])
  const guardRows = new Set(list.rows.filter(r => pathsIn(r.cells[GUARD]).length > 0).map(r => r.line))
  const ruleRows = new Set(list.rows.filter(r => pathsIn(r.cells[RULES]).length > 0).map(r => r.line))
  const namedGuard = new Set(colOf(none.filter(e => e.kind === 'missing'), GUARD).map(e => e.line))
  const namedRule = new Set(colOf(none.filter(e => e.kind === 'missing'), RULES).map(e => e.line))
  assert.deepEqual([...namedGuard].sort(), [...guardRows].sort())
  assert.deepEqual([...namedRule].sort(), [...ruleRows].sort())
})

test('#9677 五列不再寫舊狀態：已關的單與已合併的 PR 不寫成還沒做', () => {
  const stale = [
    '#2604 還開著',
    '#2504 名單上傳連續失敗時畫面要講白話，未開工',
    'PR #2596 審查中',
    '#2543 後續小 PR 清單 6 點未做',
    '一張後續 PR 收完 6 點',
    '#2615 還沒做',
    '#2615 文字常數等領隊排',
  ]
  for (const phrase of stale) assert.ok(!doc.includes(phrase), `地基清單不該再寫「${phrase}」`)
  const current = ['#2604 已於 2026-12-07 以完成關閉', '#2504 名單上傳連續失敗時畫面要講白話，已於 2026-12-05 以完成關閉', 'PR #2596 已於 2026-11-30 合併', '#2543 後續小 PR 清單 6 點已隨 #2543 合併', '#2615 守門已隨 #5347 合併']
  for (const phrase of current) assert.ok(doc.includes(phrase), `地基清單要寫「${phrase}」`)
})

test('#9698 八列不再寫舊狀態：已關的單不寫成未開工或還開著', () => {
  const stale = [
    '#2604 手機結果提示避開控制項，再做 C5 個人頁換提示照舊',
    '#2101 每種通知選層級（關／只進通知頁／跳鎖屏）的統一機制沒有任何 PR，未開工',
    '#2101 排進地基清單後領單',
    '#1764 手機群組讀不到整塊消失仍開著',
    '#2504 名單上傳連續失敗畫面要講白話，未開工',
    '#2504、#2548 排入',
    '#1813 卡住畫面清單已收成 Rust 一份（PR #2276），單未關',
    '#2402 開窗錯誤文案電腦 Rust 與手機 JS 各一份，未開工，排隊尾',
    '#1812 簽章呼叫約十幾處未收成一個函式，未開工',
    '結 #1813；#2402、#1812 排進地基清單',
    '#2304 手機語音輸入類別（C11）未開工',
    '#2353 與 #2354 仍開著',
    '完成 #2353 剩餘階段',
    '#1805 單仍開著',
    '#1805 已於 2026-12-06 以完成關閉',
    '是否 19 組全補未逐組核對',
    '核對 #1808 十九組是否全數完成並結單；#1805 結單',
    '#1892、#1979 兩張單仍開著',
    '發版常駐程式失敗通知沒留告警的兩張（#2229、#2345）開著',
    '結 #1979；#2022 做完後拿掉舊腳本',
  ]
  for (const phrase of stale) assert.ok(!doc.includes(phrase), `地基清單不該再寫「${phrase}」`)
  const current = ['#2604 手機結果提示避開控制項已於 2026-12-07 以完成關閉', '#2101 每種通知選層級（關／只進通知頁／跳鎖屏）的統一機制已落地並於 2026-12-17 驗收通過關閉', '#1764 手機群組讀不到整塊消失已於 2026-12-05 以完成關閉', '#2504 名單上傳連續失敗畫面要講白話已於 2026-12-05 以完成關閉', '#1812 簽章呼叫已收成共用函式並於 2026-12-19 驗收通過關閉', '#2402 開窗錯誤文案電腦 Rust 與手機 JS 各一份，已拆子單、卡 #6525 正本位置決定', '#2304 手機語音輸入類別（C11）已於 2026-12-16 真機驗收通過關閉', '#2353 與 #2354 都已於 2026-12-05 以完成關閉', '#1805 已於 2026-12-07 以完成關閉', '#1808 的 19 組復發各補守門已逐組核對、2026-12-15 驗收通過關閉', '#1892、#1979 都已於 2026-12-05 以完成關閉']
  for (const phrase of current) assert.ok(doc.includes(phrase), `地基清單要寫「${phrase}」`)
})

test('#9808 兩列不再寫舊狀態：已關的單不寫成還開著或沒做', () => {
  const stale = [
    '#2183 單仍是開著',
    '疑似可結單',
    '#1812 取本人簽章再呼叫後台約十幾處未收成一個函式，沒有 PR',
    '確認 #2183 可關',
    '掃描有兩個已知盲點（#2232）',
    '#2171 啟動時清掉殘留 tmp、#2239 三點前端小改，皆開著',
    '處理 #2232 補守門盲點',
  ]
  for (const phrase of stale) assert.ok(!doc.includes(phrase), `地基清單不該再寫「${phrase}」`)
  const current = ['#2183 已於 2026-12-05 以完成關閉', '#1812 取本人簽章再呼叫後台已收成共用函式，2026-12-19 以完成關閉', '#2232 守門的兩個盲點（測試模組後面的正式碼、檔名放在常數裡）已於 2026-12-05 以完成關閉', '#2171 啟動時清掉殘留 tmp、#2239 三點前端小改、#2238 附件快取成對寫入改走統一原子寫入，都已於 2026-12-05 以完成關閉']
  for (const phrase of current) assert.ok(doc.includes(phrase), `地基清單要寫「${phrase}」`)
})
