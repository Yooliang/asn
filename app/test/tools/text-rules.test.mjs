// 文字規則表的檢查程式：規則表（text-rules/rules/*.mjs）裡每個目標檔一個案例，逐條判斷「這個檔裡有沒有／不該有某段字」。
// 放在 test/ 最外層，ci/run-tests.mjs 才會跑到它；判斷方式在 text-rules/engine.mjs，規則在 text-rules/rules/。
// 規則表欄位（每條一行）：
//   op   ＝ match｜notMatch｜has｜hasNot（判斷方式見 text-rules/engine.mjs）
//   pat  ＝ 被搜的字：正規式或字串，原樣搬自原本的測試（一個字都不改、不放寬）
//   why  ＝ 原本所在的測試案例名；from ＝ 原測試檔:行號（紅了要回頭查原意時用）
//   msg  ＝ 原斷言的失敗訊息（有才寫）；lf: true ＝ 原測試讀檔後做了 \r\n→\n 的換行正規化，這裡判斷前同樣先正規化
// 目標檔路徑是 repo 根起算的相對路徑；找 repo 根的方法是從這個資料夾往上走到第一個含 .github 的目錄（資料夾之後被搬也不用改）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { evaluate, evaluateTable } from '../text-rules/engine.mjs'
import { SOURCES, readTable } from '../../../ci/gen-i18n-catalog.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RULES_DIR = path.join(HERE, '../text-rules', 'rules')

function findRepoRoot(start) {
  for (let dir = start; ; dir = path.dirname(dir)) {
    const marker = path.join(dir, '.github')
    if (fs.existsSync(marker) && fs.statSync(marker).isDirectory()) return dir
    if (path.dirname(dir) === dir) throw new Error(`從 ${start} 往上找不到含 .github 的資料夾（repo 根）`)
  }
}

async function loadTable() {
  const table = new Map()
  const files = fs.readdirSync(RULES_DIR).filter(f => f.endsWith('.mjs')).sort()
  const fileStats = []
  for (const f of files) {
    const mod = await import(pathToFileURL(path.join(RULES_DIR, f)).href)
    const entries = Object.entries(mod.default ?? {})
    fileStats.push({ file: f, targets: entries.length, rules: entries.reduce((n, [, rules]) => n + (Array.isArray(rules) ? rules.length : 0), 0), emptyTargets: entries.filter(([, rules]) => !Array.isArray(rules) || rules.length === 0).map(([target]) => target) })
    for (const [target, rules] of entries) table.set(target, [...(table.get(target) || []), ...(Array.isArray(rules) ? rules : [])])
  }
  return { table, files, fileStats }
}

const describeRule = r => {
  const pat = r.pat instanceof RegExp ? String(r.pat) : JSON.stringify(r.pat)
  return `[${r.op}] ${pat}｜案例：${r.why}｜原測試：${r.from}${r.msg ? `｜原訊息：${r.msg}` : ''}`
}

const ROOT = findRepoRoot(HERE)
const { table, files, fileStats } = await loadTable()

test('文字規則表：有載到規則', () => {
  assert.ok(files.length > 0 && table.size > 0, `規則表是空的（${RULES_DIR}）`)
})

test('#6708_文字規則_每支規則檔與每個目標至少有一條規則_不准靜默少掃', () => {
  assert.deepEqual(fileStats.filter(x => x.targets === 0 || x.rules === 0 || x.emptyTargets.length > 0), [])
  assert.deepEqual([...table].filter(([, rules]) => rules.length === 0).map(([target]) => target), [])
  assert.ok([...table.values()].flat().some(r => r.op === 'notMatch' || r.op === 'hasNot'), '沒有不准出現類的規則')
})

for (const [target, rules] of table) {
  test(`文字規則：${target}`, () => {
    let raw
    try { raw = fs.readFileSync(path.join(ROOT, ...target.split('/')), 'utf8') } catch (e) { assert.fail(`讀不到：${target}（${e.code || e.message}）`) }
    const lf = raw.replace(/\r\n/g, '\n')
    const failures = []
    if (raw.trim() === '' && rules.some(r => r.op === 'notMatch' || r.op === 'hasNot')) failures.push('目標檔是空的或只有空白：「不該出現」類的規則會空過，視為失敗')
    for (const r of rules) {
      const res = evaluate(r, r.lf ? lf : raw)
      if (!res.ok) failures.push(`${describeRule(r)}\n      → ${res.reason}`)
    }
    if (failures.length) assert.fail(`${target}：${failures.length}／${rules.length} 條規則不成立\n  ${failures.join('\n  ')}`)
  })
}

test('#6706_文字規則_不准出現類也掃繁中字串表每個值_zhPrefix只掃指定鍵開頭', () => {
  const file = SOURCES['zh-Hant']
  const zhTable = readTable(fs.readFileSync(path.join(ROOT, ...file.split('/')), 'utf8'), file)
  assert.ok(Object.keys(zhTable).length > 0, '繁中字串表讀起來是空的')
  const failures = []
  let negative = 0
  for (const [target, rules] of table) {
    for (const r of rules) {
      if (r.op !== 'notMatch' && r.op !== 'hasNot') continue
      negative++
      for (const hit of evaluateTable(r, zhTable)) failures.push(`${target} ${describeRule(r)}\n      → ${file} ${hit.key}：${hit.reason}`)
    }
  }
  assert.ok(negative > 0, '沒有不准出現類的規則可掃字串表')
  if (failures.length) assert.fail(`繁中字串表：${failures.length} 處被不准出現類的規則擋下\n  ${failures.join('\n  ')}`)
  assert.deepEqual(evaluateTable({ op: 'hasNot', pat: '畫面內容不會離開這台電腦' }, { 'x.y': '畫面內容不會離開這台電腦' }).map(h => h.key), ['x.y'])
  assert.deepEqual(evaluateTable({ op: 'notMatch', pat: /不會離開/ }, { 'x.y': '畫面內容不會離開這台電腦' }).map(h => h.key), ['x.y'])
  assert.deepEqual(evaluateTable({ op: 'hasNot', pat: '不會離開', zhPrefix: 'chat.' }, { 'chat.y': '沒事', 'x.y': '不會離開' }), [])
  assert.deepEqual(evaluateTable({ op: 'hasNot', pat: '不會離開', zhPrefix: 'chat.' }, { 'chat.y': '不會離開' }).map(h => h.key), ['chat.y'])
  assert.equal(evaluateTable({ op: 'hasNot', pat: '不會離開', zhPrefix: 'nope.' }, { 'x.y': '沒事' }).length, 1)
  assert.equal(evaluateTable({ op: 'has', pat: '沒事' }, { 'x.y': '沒事' }).length, 1)
  assert.equal(evaluateTable({ op: 'hasNot', pat: '不會離開' }, { 'x.y': '  ' }).length, 1)
  assert.equal(evaluateTable({ op: 'hasNot', pat: '不會離開', zhPrefix: 'chat.' }, { 'chat.y': '', 'x.y': '沒事' }).length, 1)
  assert.deepEqual(evaluateTable({ op: 'hasNot', pat: '不會離開', zhSkip: ['x.y'] }, { 'x.y': '不會離開', 'x.z': '不會離開' }).map(h => h.key), ['x.z'])
  assert.deepEqual(evaluateTable({ op: 'hasNot', pat: '不會離開', zhSkip: ['x.y'] }, { 'x.y': '沒事', 'x.z': '沒事' }).map(h => h.key), ['x.y'], '用不到的放行要拿掉')
  assert.deepEqual(evaluateTable({ op: 'hasNot', pat: '不會離開', zhSkip: ['gone.y'] }, { 'x.y': '沒事' }).map(h => h.key), ['gone.y'])
})
