import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { formatVerifyColumn, remainingText, verifyRows} from '../../../.github/scripts/verify-board.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8')
const NOW = Date.parse('2026-12-16T12:00:00Z')
const issue = (number, labels, comments = [], extra = {}) => ({ number, state: 'open', labels: labels.map(name => ({ name})), comments,...extra})
const assign = (name, at) => ({ body: `指定驗收人：${name}，6 小時內回結果。`, created_at: at})

test('#4646 正在驗欄：被指定的驗收人與單號都在欄裡，剩餘時間照指定留言算', () => {
const rows = verifyRows([
issue(101, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T10:30:00Z')]),
issue(99, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T05:00:00Z')]),
issue(102, ['狀態-等驗收'], [assign('布丁', '2026-12-16T11:45:00Z')]),
], NOW)
const text = formatVerifyColumn(rows)
assert.match(text, /\| 夥伴 \| 正在驗 \|/)
assert.match(text, /\| 皮皮 \| #99（已逾時 1 小時）、#101（剩 4 小時 30 分） \|/)
assert.match(text, /\| 布丁 \| #102（剩 5 小時 45 分） \|/)
})

test('#4646 只列開著的等驗收單：已關、待修、PR、沒指定驗收人的都不進欄', () => {
const rows = verifyRows([
issue(201, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T11:00:00Z')], { state: 'closed'}),
issue(202, ['狀態-待修', '驗收-皮皮'], [assign('皮皮', '2026-12-16T11:00:00Z')]),
issue(203, ['狀態-等驗收', '驗收-皮皮'], [assign('皮皮', '2026-12-16T11:00:00Z')], { pull_request: {}}),
issue(204, ['狀態-等驗收']),
], NOW)
assert.deepEqual(rows, [])
assert.match(formatVerifyColumn(rows), /\| （無） \|/)
})

test('#4646 換人後以最新指定為準；標籤與留言對不上時照標籤、時間不明照實寫', () => {
const rows = verifyRows([
issue(301, ['狀態-等驗收', '驗收-芋圓'], [assign('皮皮', '2026-12-16T06:00:00Z'), assign('芋圓', '2026-12-16T11:00:00Z')]),
issue(302, ['狀態-等驗收', '驗收-小悠'], [assign('皮皮', '2026-12-16T11:00:00Z')]),
], NOW)
const text = formatVerifyColumn(rows)
assert.match(text, /\| 芋圓 \| #301（剩 5 小時） \|/)
assert.match(text, /\| 小悠 \| #302（指定時間不明） \|/)
assert.doesNotMatch(text, /皮皮/)
})

test('#4646 剩餘時間邊界：剛好到期剩 0 分、逾時不到一小時只寫分', () => {
assert.equal(remainingText(Date.parse('2026-12-16T06:00:00Z'), NOW), '剩 0 分')
assert.equal(remainingText(Date.parse('2026-12-16T05:30:00Z'), NOW), '已逾時 30 分')
assert.equal(remainingText(null, NOW), '指定時間不明')
})

test('#4646 規則登記：開發紀律寫正在驗欄與這支腳本', () => {
assert.match(read('docs/開發紀律.md'), /正在驗/)
assert.match(read('docs/開發紀律.md'), /verify-board\.mjs/)
})
