import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { SAME_REPO } from '../helpers/pack-runs-on.mjs'

const DIR = new URL('../../../.github/workflows/', import.meta.url)
const SELF = ['self-hosted', 'gcp-trial']
const REPO = 'Yooliang/asn'

const FILES = Object.fromEntries(
  fs.readdirSync(DIR).filter(f => f.endsWith('.yml')).map(f => [f, fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n')]),
)

const RUNS_ON = /^ {4}runs-on: \$\{\{ (.+) \}\}$/
const PARALLEL = /^ {6}max-parallel: \$\{\{ (.+) \}\}$/
const ROOT_JOBS = /^ {10}ROOT_TESTS_JOBS: \$\{\{ (.+) \}\}$/

const linesOf = (files, re, needle) => Object.entries(files).flatMap(([file, src]) =>
  src.split('\n').map((l, i) => [file, i + 1, re.exec(l)?.[1]]).filter(([, , e]) => e && e.includes(needle)))

const evaluate = (expr, ctx, more = {}) => {
  const github = {
    event_name: ctx.event,
    head_ref: ctx.head ?? '',
    ref: ctx.ref ?? '',
    repository: REPO,
    event: { pull_request: { head: { repo: { full_name: ctx.headRepo ?? '' } } } },
  }
  const vars = { PACK_RUNS_ON: JSON.stringify(SELF), PACK_SQL_JOBS: '3', PACK_SQL_PARALLEL: '6', ...more }
  return new Function('github', 'vars', 'fromJSON', 'startsWith', `return (${expr})`)(github, vars, JSON.parse, (s, p) => s.startsWith(p))
}

const pr = (head, headRepo = REPO) => ({ event: 'pull_request', head, headRepo, ref: 'refs/pull/1/merge' })
const CASES = [
  ['合併包（本倉庫）', pr('pack/auto-20261225-175423'), true],
  ['版號合回（本倉庫）', pr('release/sync-0.4.16'), true],
  ['版號合回但來源是 fork', pr('release/sync-0.4.16', 'someone/asn'), false],
  ['合併包名字但來源是 fork', pr('pack/auto-1', 'someone/asn'), false],
  ['一般功能分支', pr('feature/x'), false],
  ['發版線（本倉庫）', pr('release/0.4.18'), true],
  ['發版線但來源是 fork', pr('release/0.4.18', 'someone/asn'), false],
  ['release 後面沒有斜線', pr('release0.4.18'), false],
  ['前面多一段的 release/', pr('x/release/0.4.18'), false],
  ['push 到發版線', { event: 'push', ref: 'refs/heads/release/0.4.18' }, false],
  ['push 到 main', { event: 'push', ref: 'refs/heads/main' }, true],
  ['push 到 release/sync-*', { event: 'push', ref: 'refs/heads/release/sync-0.4.16' }, false],
  ['手動觸發', { event: 'workflow_dispatch', ref: 'refs/heads/main' }, false],
  ['pull_request_target 事件', { event: 'pull_request_target', head: 'pack/auto-1', headRepo: REPO, ref: 'refs/heads/main' }, false],
]

const problemsOf = files => {
  const out = []
  const runsOn = linesOf(files, RUNS_ON, 'vars.PACK_RUNS_ON')
  if (runsOn.length < 40) out.push(`吃 PACK_RUNS_ON 的 runs-on 只找到 ${runsOn.length} 行`)
  for (const [file, line, expr] of runsOn) {
    for (const [name, ctx, onSelf] of CASES) {
      const got = evaluate(expr, ctx)
      const fallback = /\|\| fromJSON\('"([\w.-]+)"'\)$/.exec(expr)?.[1]
      if (!fallback) { out.push(`${file}:${line} 找不到退路的標籤`); continue }
      const want = onSelf ? SELF : fallback
      if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${file}:${line} ${name}：該用 ${JSON.stringify(want)}，實際 ${JSON.stringify(got)}`)
    }
  }
  const sql = { parallel: linesOf(files, PARALLEL, 'vars.PACK_SQL_PARALLEL'), jobs: linesOf(files, ROOT_JOBS, 'vars.PACK_SQL_JOBS') }
  if (sql.parallel.length !== 1 || sql.jobs.length !== 1) out.push('資料庫測試的 max-parallel 或 ROOT_TESTS_JOBS 沒有剛好各一行')
  for (const [name, ctx, onSelf] of CASES) {
    for (const [file, line, expr] of sql.parallel) {
      const got = evaluate(expr, ctx)
      if (got !== (onSelf ? 6 : 4)) out.push(`${file}:${line} ${name}：max-parallel 該是 ${onSelf ? 6 : 4}，實際 ${got}`)
    }
    for (const [file, line, expr] of sql.jobs) {
      const got = evaluate(expr, ctx)
      if (got !== (onSelf ? '3' : '')) out.push(`${file}:${line} ${name}：ROOT_TESTS_JOBS 該是 ${JSON.stringify(onSelf ? '3' : '')}，實際 ${JSON.stringify(got)}`)
    }
  }
  return out
}

const RELEASE = " || startsWith(github.head_ref, 'release/')"

test('#8104 發版線與版號合回（本倉庫的 release/*）與合併包、主線 push 一樣讀 PACK_RUNS_ON，fork 與其他分支一律 GitHub 機器', () => {
  assert.deepEqual(problemsOf(FILES), [])
})

test('#8104 守門本身會紅：退回只放行合併包、縮回只認版號合回、拿掉斜線、拿掉只認本倉庫', () => {
  const file = 'asn-node-tests.yml'
  const src = FILES[file]
  assert.ok(src.includes(RELEASE), '找不到發版線的條件，壞例子無從替換')
  const bad = (from, to) => problemsOf({ ...FILES, [file]: src.replaceAll(from, to) }).length
  assert.ok(bad(RELEASE, '') > 0, '退回只放行合併包')
  assert.ok(bad("'release/'", "'release/sync-'") > 0, '縮回只認版號合回')
  assert.ok(bad("'release/'", "'release'") > 0, '拿掉斜線')
  assert.ok(bad(SAME_REPO, '') > 0, '拿掉只認本倉庫')
  assert.ok(bad("github.ref == 'refs/heads/main'", "startsWith(github.ref, 'refs/heads/')") > 0, '主線條件放寬成任何分支的 push')
})

test('#7062 長任務：兩個變數都設了才集中到有長任務標籤的機器，少一個就跟其他工作一樣', () => {
  const one = [...SELF, 'pack-long']
  const long = linesOf(FILES, RUNS_ON, 'vars.PACK_RUNS_ON_LONG')
  assert.equal(long.length, 5)
  const set = JSON.stringify(one)
  for (const [file, line, expr] of long) {
    for (const [name, ctx, onSelf] of CASES) {
      const where = `${file}:${line} ${name}`
      assert.deepEqual(evaluate(expr, ctx, { PACK_RUNS_ON_LONG: set }), onSelf ? one : 'ubuntu-24.04', where)
      assert.deepEqual(evaluate(expr, ctx, { PACK_RUNS_ON_LONG: '' }), onSelf ? SELF : 'ubuntu-24.04', `${where}（長任務變數沒設）`)
      assert.deepEqual(evaluate(expr, ctx, { PACK_RUNS_ON: '', PACK_RUNS_ON_LONG: set }), 'ubuntu-24.04', `${where}（只設長任務變數）`)
    }
  }
  for (const [file, line, expr] of linesOf(FILES, RUNS_ON, 'vars.PACK_RUNS_ON')) {
    if (long.some(([f, l]) => f === file && l === line)) continue
    assert.deepEqual(evaluate(expr, CASES[0][1], { PACK_RUNS_ON_LONG: set }), SELF, `${file}:${line} 其他工作不受長任務變數影響`)
  }
})
