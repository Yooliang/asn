import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8')
const discipline = read('docs/開發紀律.md')
const outlet = read('docs/唯一出口.md')
const section9 = discipline.slice(discipline.indexOf('## 九、追蹤'), discipline.indexOf('## 九之一'))
const boardRow = outlet.split('\n').find(line => line.startsWith('| 人物表「正在驗」欄的產出'))

test('#4646 九.4 發表程序：發人物表的人發出前在 repo 根目錄跑指令，輸出併入正在驗欄', () => {
assert.ok(section9.includes('發人物表的人發出前要在 repo 根目錄跑 `node .github/scripts/verify-board.mjs`'), '九.4 要寫明誰在發出前、在 repo 根目錄跑哪條指令')
assert.ok(section9.includes('把輸出併入人物表的「正在驗」欄'), '九.4 要寫明輸出併入「正在驗」欄')
})

test('#4646 九.4 失敗處置：跑失敗照實寫正在驗欄讀不到附錯誤，不沿用舊版、不留空', () => {
assert.ok(section9.includes('跑失敗時欄位照實寫「正在驗欄讀不到」並附錯誤'), '九.4 要寫明跑失敗時欄位照實寫「正在驗欄讀不到」並附錯誤')
assert.ok(section9.includes('不沿用舊版、不留空'), '九.4 要寫明失敗時不沿用舊版、不留空')
assert.ok(section9.includes('也不靠人數補欄'), '九.4 要寫明失敗時不靠人數補欄')
})

test('#4646 守門表照實：發表併欄是靠人、欄內容算得對才是機器擋', () => {
const rows = discipline.split('\n').filter(line => line.startsWith('|') && line.includes('正在驗'))
assert.ok(rows.some(line => line.includes('發人物表的人發出前') && line.includes('| 靠人 |')), '守門表要把發表前跑指令併欄登記為靠人')
assert.ok(rows.some(line => line.includes('「正在驗」欄的內容算得對') && line.includes('| 機器擋 |')), '守門表要把欄內容算得對登記為機器擋')
assert.ok(!rows.some(line => line.includes('發人物表的人發出前') && line.includes('| 機器擋 |')), '發表併欄沒有機器在擋，不准宣稱機器擋')
})

test('#4646 唯一出口登記：verify-board.mjs 是正在驗欄唯一產出，不准另寫認指定邏輯', () => {
assert.ok(boardRow, '唯一出口要有登記人物表「正在驗」欄產出的那一列')
assert.ok(boardRow.includes('`.github/scripts/verify-board.mjs`'), '登記列的唯一出口要是 verify-board.mjs')
assert.ok(boardRow.includes('這支是「正在驗」欄的唯一產出'), '登記列要寫明這支是「正在驗」欄的唯一產出')
assert.ok(boardRow.includes('不准在別處另寫認指定驗收人的邏輯'), '登記列要寫明不准另寫認指定驗收人的邏輯')
assert.ok(boardRow.includes('`app/test/tools/verify-board-procedure-4646.test.mjs`'), '登記列的守門測試要寫本支')
})
