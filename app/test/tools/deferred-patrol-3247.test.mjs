import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { deferredRefs, fetchMergedPrs, gitMentionedAfter, judge, patrol, toTicket } from '../../../ci/deferred-patrol.mjs'
import { lineMilestone } from '../../../release/version_line.mjs'

const body = less => `## 必填檢查
- [x] **手機和電腦一起改了嗎？** 說明：只加守門與文件，不改 App 的行為。
- [x] **這張少做了什麼？** 說明：${less}

## 復發單號
不是復發。
`
const PR_3431 = { number: 3431, mergedAt: '2026-12-11T10:00:00Z', mergeSha: 'a', body: body(`
  - \`.ok()\` 與 \`unwrap_or_default\` 機器沒擋，仍靠一審（#2617）
  - 756 處舊帳這張沒清（#2617）
  - 其他等價寫法與誤報另開單處理（#3432）`) }
const PR_3429 = { number: 3429, mergedAt: '2026-12-11T09:40:00Z', mergeSha: 'b', body: body(`
  - 提交訊息與 diff 新增行沒掃，理由見上面的盤點（#3247）
  - 第 3 層「懸空延後巡檢」沒做（#3247）`) }
const PR_NONE = { number: 3433, mergedAt: '2026-12-11T10:05:00Z', mergeSha: 'c', body: body('無') }

const NOW = Date.parse('2026-12-15T01:07:00Z')
const issue = (over = {}) => ({ title: '吞錯誤守門第二版', state: 'open', state_reason: null, milestone: { title: '之後' }, labels: [], assignees: [], updated_at: '2026-12-15T00:00:00Z', ...over })
const one = (over, floor) => judge(new Map([[3432, [{ pr: 3431, mergedAt: PR_3431.mergedAt, mergeSha: 'a', line: 'x（#3432）' }]]]),
  new Map([[3432, toTicket(issue(over))]]), { now: NOW, mentionedAfter: () => false, floor })

test('#3247 巡檢：只收少做項目帶的單號，「無」不算', () => {
  const refs = deferredRefs([PR_3431, PR_3429, PR_NONE])
  assert.deepEqual([...refs.keys()], [2617, 3432, 3247])
  assert.equal(refs.get(2617).length, 2)
  assert.deepEqual(refs.get(3247).map(r => r.pr), [3429, 3429])
})

test('#3247 巡檢：單已關、併入後主線沒提交提到它才列', () => {
  const closed = { state: 'closed', state_reason: 'not_planned' }
  assert.deepEqual(one(closed).closedUnmentioned.map(r => [r.number, r.reason]), [[3432, 'not_planned']])
  const refs = deferredRefs([PR_3431])
  const tickets = new Map([...refs.keys()].map(n => [n, toTicket(issue(closed))]))
  assert.deepEqual(judge(refs, tickets, { now: NOW, mentionedAfter: () => true }).closedUnmentioned, [])
})

test('#3247 巡檢：沒人領只算目前版本線與不佔版本；有領取標籤或指派的不列', () => {
  const line = lineMilestone()
  for (const title of [line, '不佔版本']) assert.equal(one({ milestone: { title } }).unclaimed.length, 1, title)
  assert.equal(one({ milestone: { title: '之後' } }).unclaimed.length, 0)
  assert.equal(one({ milestone: null }).unclaimed.length, 0)
  assert.equal(one({ milestone: { title: line }, labels: [{ name: '領取-佩' }] }).unclaimed.length, 0)
  assert.equal(one({ milestone: { title: line }, assignees: [{ login: 'x' }] }).unclaimed.length, 0)
})

test('#5659 巡檢看哪個里程碑跟著版本線下限走，不寫死版號', () => {
  assert.equal(one({ milestone: { title: '0.9' } }, '0.9.0').unclaimed.length, 1)
  for (const title of ['0.3', '0.4']) assert.equal(one({ milestone: { title } }, '0.9.0').unclaimed.length, 0, title)
  const listed = { number: 3431, body: PR_3431.body, base: { ref: 'main' }, merged_at: PR_3431.mergedAt, updated_at: PR_3431.mergedAt, merge_commit_sha: 'a' }
  const api = url => (url.includes('/pulls?') ? [listed] : issue({ milestone: { title: '0.9' } }))
  assert.match(patrol({ api, mentionedAfter: () => true, now: NOW, floor: '0.9.0' }), /沒人領（2）/)
})

test('#3247 巡檢：超過 3 天沒動不分里程碑都列，剛好 3 天不列', () => {
  assert.deepEqual(one({ updated_at: '2026-12-11T00:00:00Z' }).stale.map(r => r.days), [4])
  assert.equal(one({ updated_at: '2026-12-12T01:07:00Z' }).stale.length, 0)
})

test('#3247 巡檢：翻頁翻到比起算點舊就停；沒併、併到別的分支、起算前併的不算', () => {
  const pr = (number, over = {}) => ({ number, body: '', base: { ref: 'main' }, merged_at: '2026-12-12T00:00:00Z', updated_at: '2026-12-12T00:00:00Z', merge_commit_sha: 's', ...over })
  const pages = [
    Array.from({ length: 100 }, (_, i) => pr(i + 1, i ? { merged_at: null } : {})),
    [pr(201), pr(202, { base: { ref: 'release/x' } }), pr(203, { merged_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' })],
  ]
  const asked = []
  const found = fetchMergedPrs(url => { asked.push(url); return pages[asked.length - 1] })
  assert.deepEqual(found.map(p => p.number), [1, 201])
  assert.equal(asked.length, 2)
})

test('#3247 巡檢：整趟輸出列出是哪張 PR 的哪一行；沒有要處理的也講明', () => {
  const listed = { number: 3431, body: PR_3431.body, base: { ref: 'main' }, merged_at: PR_3431.mergedAt, updated_at: PR_3431.mergedAt, merge_commit_sha: 'a' }
  const run = over => patrol({ api: url => (url.includes('/pulls?') ? [listed] : issue(over)), mentionedAfter: () => true, now: NOW })
  const red = run({ milestone: { title: lineMilestone() } })
  assert.match(red, /指到 2 張單（GitHub 呼叫 3 次）/)
  assert.match(red, /沒人領（2）/)
  assert.match(red, /來自 #3431：- 756 處舊帳這張沒清（#2617）/)
  assert.match(run({}), /沒有要處理的/)
})

test('#3247 巡檢：用真的 git 看併入後有沒有提交提到單號，#123 不算提到 #12', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-patrol-'))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', '併入前（#7）')
  const merged = git('rev-parse', 'HEAD')
  git('commit', '-q', '--allow-empty', '-m', '修好（#12）')
  git('commit', '-q', '--allow-empty', '-m', '別的事（#345）')
  const mentioned = gitMentionedAfter(dir, 'HEAD')
  assert.equal(mentioned(12, merged), true)
  assert.equal(mentioned(34, merged), false)
  assert.equal(mentioned(7, merged), false)
  fs.rmSync(dir, { recursive: true, force: true })
})
