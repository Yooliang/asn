import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const workflow = fs.readFileSync(new URL('../../../.github/workflows/asn-issue-status.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const due = workflow.slice(workflow.indexOf('\n  patrol-due:'), workflow.indexOf('\n  verify-patrol:'))
const patrol = workflow.slice(workflow.indexOf('\n  verify-patrol:'), workflow.indexOf('\n  device-remainder:'))

test('#4643 排程不照時間跑：有人留言或改標籤也帶起巡檢', () => {
  const condition = due.match(/\n {4}if: (.*)/)[1]
  for (const part of [/event_name\s+==\s+'schedule'/, /event_name\s+==\s+'issue_comment'/, /event_name\s+==\s+'issues' && github\.event\.action\s+==\s+'labeled'/]) assert.match(condition, part)
})

test('#4643 同一小時只有第一個事件進巡檢的排隊群組，不擠掉等著的真機轉單', () => {
  assert.doesNotMatch(due, /concurrency:/)
  assert.match(due, /echo "now=\$\(date -u \+%Y%m%d%H\)" >> "\$GITHUB_OUTPUT"/)
  assert.match(due, /\n {4}cache-mode: write\n/, '留言與改標籤觸發的工作預設只能讀快取，沒宣告就存不了')
  assert.match(due, /touch \.patrolled/)
  assert.match(due, /key: verify-patrol-\$\{\{ steps\.hour\.outputs\.now \}\}/)
  assert.match(due, /due: \$\{\{ steps\.patrolled\.outputs\.cache-hit != 'true' \}\}/)
  assert.match(patrol, /needs: patrol-due\n {4}if: \$\{\{ needs\.patrol-due\.outputs\.due == 'true' \}\}/)
})
