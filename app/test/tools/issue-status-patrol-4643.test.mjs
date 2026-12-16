import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const workflow = fs.readFileSync(new URL('../../../.github/workflows/asn-issue-status.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const job = workflow.slice(workflow.indexOf('\n  verify-patrol:'), workflow.indexOf('\n  device-remainder:'))

test('#4643 排程不照時間跑：有人留言或改標籤也帶起巡檢', () => {
  const condition = job.match(/\n {4}if: (.*)/)[1]
  for (const part of [/event_name\s+==\s+'schedule'/, /event_name\s+==\s+'issue_comment'/, /event_name\s+==\s+'issues' && github\.event\.action\s+==\s+'labeled'/]) assert.match(condition, part)
})

test('#4643 事件帶起的巡檢同一小時只跑一次，跑失敗不算跑過', () => {
  assert.match(job, /run: echo "now=\$\(date -u \+%Y%m%d%H\)" >> "\$GITHUB_OUTPUT"/)
  assert.match(job, /key: verify-patrol-\$\{\{ steps\.hour\.outputs\.now \}\}/)
  assert.match(job, /if: \$\{\{ steps\.patrolled\.outputs\.cache-hit != 'true' \}\}/)
  assert.match(job, /run: node \.github\/scripts\/issue-status\.mjs && touch \.patrolled/)
  assert.match(job, /group: asn-issue-status-patrol\n {6}cancel-in-progress: false/)
})
