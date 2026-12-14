import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ITEMS, evaluate, parseChecklist, trackedCheck } from '../../../ci/pr-checklist.mjs'

const TEMPLATE = fs.readFileSync(new URL('../../../.github/pull_request_template.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const body = (less, after = '') => `## 說明
改了設定頁。

## 必填檢查
- [x] **手機和電腦一起改了嗎？** 說明：兩邊共用同一個元件，手機和電腦一起改了
- [x] **測試用的是真資料或真路徑嗎？** 說明：用真資料庫裡實際存的啟動設定當輸入
- [x] **有「舊程式會紅」的回歸測試嗎？** 測試名稱：launcher-term-rows.test.mjs 的「真資料」那條，還原驗證會紅
- [x] **有新增的共用東西嗎？** 說明：無
${less}
${after}
## 復發單號
（沒有）
`
const line = desc => `- [x] **這張少做了什麼？** 說明：${desc}`
const run = b => evaluate({ title: 'x', body: b, headRef: 'fix/x', labels: [], files: ['app/ui/pages/list/list.js'] })

test('#3247_整項被刪掉就紅', () => {
  const r = run(body(''))
  assert.equal(r.pass, false)
  assert.ok(r.errors.some(e => e.includes('這張少做了什麼') && e.includes('找不到這一項')))
})

test('#3247_範本原文勾了沒改說明_紅', () => {
  const filled = TEMPLATE.replace('- [ ] **這張少做了什麼？**', '- [x] **這張少做了什麼？**')
  const item = parseChecklist(filled).find(i => i.id === 'less')
  assert.equal(item.checked, true)
  assert.equal(item.ok, false)
  assert.match(item.why, /沒有填/)
})

test('#3247_只寫「無」_通過', () => {
  for (const v of ['無', '無。', '（無）']) assert.equal(run(body(line(v))).pass, true, v)
})

test('#3247_寫了少做但沒帶單號_紅，指出那一行', () => {
  const r = run(body(line('手機版這次沒有接，下一張再做')))
  assert.equal(r.pass, false)
  assert.ok(r.errors.some(e => e.includes('沒帶單號') && e.includes('手機版這次沒有接')))
})

test('#3247_「無」後面接話不算沒少做_紅', () => {
  assert.equal(run(body(line('無，但手機版留到之後'))).pass, false)
  assert.equal(run(body(line('無（只改文件）'))).pass, false)
})

test('#3247_每一行都帶單號_通過；其中一行沒帶就紅', () => {
  const good = body(`${line('')}\n  - 手機版還沒接（#3300）\n  - 後台清舊欄位另開 asn#3301`)
  assert.equal(run(good).pass, true)
  const bad = body(`${line('')}\n  - 手機版還沒接（#3300）\n  - 後台清舊欄位之後再說`)
  const r = run(bad)
  assert.equal(r.pass, false)
  assert.ok(r.errors.some(e => e.includes('有 1 行沒帶單號') && e.includes('後台清舊欄位之後再說')))
})

test('#3247_緊接著的「只改一邊」「不是復發」那幾行不算少做項目', () => {
  const after = '只改一邊：電腦版本來就有這個功能\n不是復發：這是分兩段做的第二段'
  assert.equal(run(body(line('無'), after)).pass, true)
  assert.equal(run(body(line('手機版還沒接（#3300）'), after)).pass, true)
})

test('#3247_整項沒過時不重複報單號那一條；免檢查表的 PR 不看這一項', () => {
  const unchecked = body('- [ ] **這張少做了什麼？** 說明：手機版這次沒有接')
  assert.equal(trackedCheck(parseChecklist(unchecked)).required, false)
  const exempt = evaluate({ title: 'docs', body: '', headRef: 'docs/x', labels: ['免檢查表'], files: ['docs/x.md'] })
  assert.equal(exempt.pass, true)
})

test('#3247_範本教人寫「無」或帶單號，關鍵字和檢查程式一致', () => {
  const item = ITEMS.find(i => i.id === 'less')
  assert.ok(TEMPLATE.includes(item.key))
  assert.match(TEMPLATE, /沒有少做就只寫「無」/)
  assert.match(TEMPLATE, /每一行帶追蹤單號/)
})
