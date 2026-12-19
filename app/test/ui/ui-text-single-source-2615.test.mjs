import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBaseRef, existsAt, showAt } from '../helpers/pr-base.mjs'
import { duplicateGroups, scanUi, cjkLines, normalizeText } from '../helpers/ui-text-scan-2615.mjs'

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const UI = path.join(APP, 'ui')
const GOLDEN = path.join(APP, 'test/golden/ui-text-duplicates.json')
const GOLDEN_GIT = 'app/test/golden/ui-text-duplicates.json'
const UPDATE = 'ASN_GOLDEN_UPDATE=1 node --test test/ui/ui-text-single-source-2615.test.mjs'

const now = duplicateGroups(scanUi(UI))
const listNow = cjkLines(fs.readFileSync(path.join(UI, 'pages/list/list.html'), 'utf8'))
let baseline = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'))
if (process.env.ASN_GOLDEN_UPDATE === '1') {
  const groups = {}
  for (const [t, files] of Object.entries(baseline.groups)) {
    const kept = files.filter(f => (now[t] ?? []).includes(f))
    if (kept.length >= 2) groups[t] = kept
  }
  const exempt = Object.fromEntries(Object.entries(baseline.exempt).filter(([t]) => (now[t] ?? []).length >= 2))
  baseline = { groups, exempt, listHtmlCjkLines: Math.min(baseline.listHtmlCjkLines, listNow) }
  fs.writeFileSync(GOLDEN, JSON.stringify(baseline, null, 2) + '\n')
}
const exemptTexts = new Set(Object.keys(baseline.exempt))

test('#2615 前提：掃得到畫面程式與既有重複，基準形狀正確', () => {
  assert.ok(Object.keys(now).length >= 10, `只掃到 ${Object.keys(now).length} 組重複，掃描可能壞了`)
  assert.deepEqual(Object.keys(baseline.groups), Object.keys(baseline.groups).sort(), '基準的句子要排序')
  for (const [t, files] of Object.entries(baseline.groups)) {
    assert.ok(files.length >= 2, `「${t}」基準至少要兩個檔`)
    assert.deepEqual(files, [...files].sort(), `「${t}」的檔名要排序`)
    for (const f of files) assert.ok(fs.existsSync(path.join(UI, f)), `${f}：檔案不在了，請執行 ${UPDATE}`)
  }
  for (const [t, reason] of Object.entries(baseline.exempt)) {
    assert.ok(typeof reason === 'string' && reason.length > 0, `「${t}」的例外要寫理由`)
    assert.ok(!(t in baseline.groups), `「${t}」不能同時在基準與例外`)
  }
})

test('#2615 純函式：同句跨檔算重複，同檔重複、註解、短句不算', () => {
  const files = {
    'a.mjs': "export const x = '送出失敗，請稍後再試'\nexport const y = '送出失敗，請稍後再試'\n// '註解裡的句子不算重複喔'\nexport const z = '短句'",
    'b.mjs': 'export const p = "送出失敗，請稍後再試"\nexport const q = \'短句\'',
    'c.html': '<p title="滑鼠停留的說明文字">畫面上的說明文字</p>',
    'd.html': '<div>畫面上的說明文字</div><span>滑鼠停留的說明文字</span>',
  }
  const got = duplicateGroups(files)
  assert.deepEqual(got['送出失敗，請稍後再試'], ['a.mjs', 'b.mjs'])
  assert.deepEqual(got['畫面上的說明文字'], ['c.html', 'd.html'])
  assert.deepEqual(got['滑鼠停留的說明文字'], ['c.html', 'd.html'])
  assert.equal(got['註解裡的句子不算重複喔'], undefined)
  assert.equal(got['短句'], undefined)
  assert.equal(normalizeText('請稍候 ...'), normalizeText('請稍候…'))
})

test('#2615 真資料：把一句既有文字貼進另一檔，守門要抓到新重複', () => {
  const files = scanUi(UI)
  const target = 'pages/list/list.html'
  const mutated = { ...files, [target]: files[target] + '\n<p>送出失敗，請稍後再試</p>' }
  const got = duplicateGroups(mutated)
  assert.ok((got['送出失敗，請稍後再試'] ?? []).includes(target), '貼進去的句子沒被抓到，掃描壞了')
  assert.ok(!(now['送出失敗，請稍後再試'] ?? []).includes(target), '前提變了：list.html 本來就有這句，請換一句測')
})

test('#2615 只准減少：不准新增重複組，舊組不准擴散到新檔', () => {
  const worse = []
  for (const [t, files] of Object.entries(now)) {
    if (exemptTexts.has(t)) continue
    const allowed = baseline.groups[t]
    if (!allowed) { worse.push(`新重複「${t}」：${files.join('、')}`); continue }
    const extra = files.filter(f => !allowed.includes(f))
    if (extra.length) worse.push(`「${t}」擴散到 ${extra.join('、')}`)
  }
  assert.deepEqual(worse, [], `使用者文字只放一份常數（開發紀律一.3），請收成常數引用，不要再抄一份：\n${worse.join('\n')}`)
})

test('#2615 減少了要更新基準，基準才會越變越短', () => {
  const better = []
  for (const [t, files] of Object.entries(baseline.groups)) {
    const kept = files.filter(f => (now[t] ?? []).includes(f))
    if (kept.length < files.length) better.push(`「${t}」基準 ${files.length} 檔，現在 ${kept.length} 檔`)
  }
  for (const t of exemptTexts) {
    if ((now[t] ?? []).length < 2) better.push(`例外「${t}」已經不重複了`)
  }
  assert.deepEqual(better, [], `重複變少了，請執行 ${UPDATE} 更新基準：\n${better.join('\n')}`)
})

test('#2615 list.html 寫死中文的行數只准減少', () => {
  assert.ok(listNow <= baseline.listHtmlCjkLines,
    `list.html 含中文 ${listNow} 行，基準 ${baseline.listHtmlCjkLines} 行：新文字請放常數或共用零件，不要寫死在頁面`)
  assert.equal(listNow, baseline.listHtmlCjkLines,
    `list.html 含中文變少了（${listNow} < ${baseline.listHtmlCjkLines}），請執行 ${UPDATE} 更新基準`)
})

test('#2615 基準檔只准刪不准加：每一組都不比 PR base 上的大', t => {
  const base = resolveBaseRef(APP)
  if (base.skip) return t.skip(base.skip)
  if (!existsAt(APP, base.ref, GOLDEN_GIT)) return t.skip('PR base 上還沒有基準檔（第一次加入）')
  const old = JSON.parse(showAt(APP, base.ref, GOLDEN_GIT))
  const grew = []
  for (const [text, files] of Object.entries(baseline.groups)) {
    const extra = files.filter(f => !(old.groups[text] ?? []).includes(f))
    if (extra.length) grew.push(`「${text}」比 base 多了 ${extra.join('、')}`)
  }
  for (const text of Object.keys(baseline.exempt)) {
    if (!(text in old.exempt)) grew.push(`例外「${text}」是 base 上沒有的新例外`)
  }
  if (baseline.listHtmlCjkLines > old.listHtmlCjkLines) grew.push('list.html 中文行數基準比 base 大')
  assert.deepEqual(grew, [], `基準檔只准往下改：\n${grew.join('\n')}`)
})
