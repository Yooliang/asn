// 文字規則表的檢查程式：規則表（text-rules/rules/*.mjs）裡每個目標檔一個案例，逐條判斷「這個檔裡有沒有／不該有某段字」。
// 放在 test/ 最外層，scripts/run-tests.mjs 才會跑到它；判斷方式在 text-rules/engine.mjs，規則在 text-rules/rules/。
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
import { evaluate } from '../text-rules/engine.mjs'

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
  for (const f of files) {
    const mod = await import(pathToFileURL(path.join(RULES_DIR, f)).href)
    for (const [target, rules] of Object.entries(mod.default)) table.set(target, [...(table.get(target) || []), ...rules])
  }
  return { table, files }
}

const describeRule = r => {
  const pat = r.pat instanceof RegExp ? String(r.pat) : JSON.stringify(r.pat)
  return `[${r.op}] ${pat}｜案例：${r.why}｜原測試：${r.from}${r.msg ? `｜原訊息：${r.msg}` : ''}`
}

const ROOT = findRepoRoot(HERE)
const { table, files } = await loadTable()

test('文字規則表：有載到規則', () => {
  assert.ok(files.length > 0 && table.size > 0, `規則表是空的（${RULES_DIR}）`)
})

for (const [target, rules] of table) {
  test(`文字規則：${target}`, () => {
    let raw
    try { raw = fs.readFileSync(path.join(ROOT, ...target.split('/')), 'utf8') } catch (e) { assert.fail(`讀不到：${target}（${e.code || e.message}）`) }
    const lf = raw.replace(/\r\n/g, '\n')
    const failures = []
    if (raw === '' && rules.some(r => r.op === 'notMatch' || r.op === 'hasNot')) failures.push('目標檔是空的：「不該出現」類的規則會空過，視為失敗')
    for (const r of rules) {
      const res = evaluate(r, r.lf ? lf : raw)
      if (!res.ok) failures.push(`${describeRule(r)}\n      → ${res.reason}`)
    }
    if (failures.length) assert.fail(`${target}：${failures.length}／${rules.length} 條規則不成立\n  ${failures.join('\n  ')}`)
  })
}
