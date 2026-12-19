import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import {
  composeNotes, noteOf, noteWarnings, OPENED_MARKER, prBody, SECURITY_NOTE, shipsToUsers,
} from '../../../release/release_pr.mjs'
import { FAILED_MESSAGE, openedMessage, RELEASE_PR_EVERY_MS } from '../../../release/release_pr_launch.mjs'
import { lineTitleOf } from '../../../release/release_line.mjs'
import { parseArgs, realDeps, runDaemon } from '../../../release/auto_publish.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { evaluate } from '../../../ci/pr-checklist.mjs'
import { repoRoot } from '../../../build/lib/root.mjs'
import { env, opts } from '../helpers/auto-publish-env.mjs'

const APP = ['app/ui/lib/chat/bare-url.mjs']
const member = (number, title, files = APP) => ({ number, title, files })

test('#3790 只有動到使用者那邊正式檔的 PR 寫進更新說明', () => {
  assert.equal(shipsToUsers(['app/ui/a.mjs']), true)
  assert.equal(shipsToUsers(['plugins/claude-mod/hooks/control.ts']), true)
  assert.equal(shipsToUsers(['shared/backend-config.mjs']), true)
  assert.equal(shipsToUsers(['shared/a.mjs']), true)
  assert.equal(shipsToUsers(['app/test/ui/a.test.mjs', 'ci/scope.mjs', 'release/release_pr.mjs', 'docs/a.md', 'app/CHANGELOG.md', '.github/workflows/a.yml']), false)
  const { notes, skipped } = composeNotes([member(1, '新增快捷鍵'), member(2, '發版腳本改一下', ['release/a.mjs'])])
  assert.deepEqual(notes, [{ line: '新增：快捷鍵', numbers: [1] }])
  assert.deepEqual(skipped, [2])
})

test('#3790 標題整理成新增、改善、修正，單號拿掉', () => {
  assert.equal(noteOf('開新夥伴的第一句話只送新出現的那位（＃4214）'), '改善：開新夥伴的第一句話只送新出現的那位')
  assert.equal(noteOf('修同名夥伴的提示（#4214）'), '修正：同名夥伴的提示')
  assert.equal(noteOf('fix(chat): 長訊息變慢 (#12)'), '修正：長訊息變慢')
  assert.equal(noteOf('新增：終端選字就複製'), '新增：終端選字就複製')
  assert.equal(noteOf('有發布線時改配腳本（＃3564 第三張，開關關著行為不變）'), '改善：有發布線時改配腳本')
})

test('#3790 涉及安全性的合併成一條、不帶細節', () => {
  const { notes } = composeNotes([member(7, '安全：金鑰外洩的洞補起來'), member(8, '修安全檢查繞過')])
  assert.deepEqual(notes, [{ line: SECURITY_NOTE, numbers: [7, 8] }])
  const body = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'a'.repeat(40), notes, skipped: [], missing: [] })
  assert.doesNotMatch(body, /金鑰|繞過/)
})

test('#3790 超過官網條數上限要在 PR 內文講', () => {
  const many = Array.from({ length: 31 }, (_, i) => ({ line: `改善：第 ${i} 項調整`, numbers: [i + 1] }))
  assert.match(noteWarnings(many).join(), /超過官網上限 30 條/)
  assert.deepEqual(noteWarnings(many.slice(0, 30)), [])
  const warnBody = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'a'.repeat(40), notes: many, skipped: [], missing: [] })
  assert.match(warnBody, /### 發版前要處理/)
  assert.doesNotMatch(warnBody, /併之前要處理/)
  assert.match(noteWarnings([{ line: '改善：支援 <br> 標籤', numbers: [9] }]).join(), /發版前要改寫（#9）/)
  assert.match(noteWarnings(many).join(), /發版前要合併到上限以內/)
  assert.doesNotMatch(noteWarnings(many).join(), /併之前/)
})

test('#3790 PR 內文過得了檢查表本身的規則（不靠 release 分支豁免）', () => {
  const { notes } = composeNotes([member(1, '之後再做的提示先不做了'), member(2, '修 @someone 回報的下一版問題')])
  const body = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'b'.repeat(40), notes, skipped: [3], missing: [4] })
  const result = evaluate({ title: lineTitleOf('0.3.30'), number: 99, body, headRef: 'not-exempt', files: COMMIT_PATHS, baseTitles: [] })
  assert.deepEqual(result.errors, [])
  assert.match(body, /`修正：@someone 回報的下一版問題` ← #2/)
  assert.match(body, /### 沒進更新說明的單號\n#3/)
  assert.match(body, /\*\*要人看過\*\*，要改就改在發版分支上/)
  assert.match(body, /node release\/release_pr\.mjs --abandon-line 0\.3\.30/)
  assert.doesNotMatch(body, /版本 PR|再併|git revert/)
  assert.match(body, new RegExp(`範圍是最近上架的 v0\\.3\\.29 之後到起點 ${'b'.repeat(40)}。`))
  assert.match(body, new RegExp(`\n起點：${'b'.repeat(40)}\n`), '起點寫完整 40 碼，打標籤前才比得準')
  assert.match(body, /草稿，\*\*不合併\*\*/)
  assert.doesNotMatch(body, /對應 #/)
})

const daemon = async (e, over, rounds, step) => runDaemon({ ...opts, interval: 120, once: false, ...over }, e.deps, { proc: new EventEmitter(), rounds, sleep: async () => { e.clock.t += step } })
const prSpawns = e => e.calls.spawn.filter(([, args]) => args[0].endsWith('release_pr.mjs'))

function daemonEnv(status, stdout) {
  const e = env()
  e.deps.spawn = (bin, args, o) => { e.calls.spawn.push([bin, args, o]); return { status, stdout, stderr: '子程序原文' } }
  return e
}

test('#3790 常駐程式沒開旗標就不開發版線', async () => {
  const e = daemonEnv(0, '')
  await daemon(e, {}, 2, RELEASE_PR_EVERY_MS)
  assert.equal(prSpawns(e).length, 0)
})

test('#3790 開旗標後最多每 15 分鐘跑一次，開成貼群組', async () => {
  const e = daemonEnv(0, `${OPENED_MARKER} 0.3.30 4250\n`)
  await daemon(e, { releasePr: true }, 3, RELEASE_PR_EVERY_MS / 2)
  assert.equal(prSpawns(e).length, 2)
  assert.deepEqual(e.calls.posts, [openedMessage('0.3.30', '4250'), openedMessage('0.3.30', '4250')])
  assert.equal(prSpawns(e)[0][1].includes('--dry-run'), false)
})

test('#3790 沒開成只貼一次固定句，不帶子程序原文，發佈迴圈照跑', async () => {
  const e = daemonEnv(1, '')
  await daemon(e, { releasePr: true, dryRunOnly: true }, 3, RELEASE_PR_EVERY_MS)
  assert.equal(prSpawns(e).length, 3)
  assert.deepEqual(e.calls.posts, [FAILED_MESSAGE])
  assert.match(FAILED_MESSAGE, /^發版線沒開成/)
  assert.equal(prSpawns(e)[0][1].includes('--dry-run'), false, '--dry-run-only 只擋正式發佈，開線照常真跑（#2022）')
  assert.equal(e.calls.gh.length, 6)
})

test('#3790 旗標：預設關、巡檢可帶、重啟常駐時帶著、不能配一次性子命令', () => {
  assert.equal(parseArgs([]).releasePr, false)
  assert.equal(parseArgs(['--check-alive', '--release-pr']).error, null)
  assert.ok(parseArgs(['--release-pr', '--ack', 'desktop@0.3.1']).error)
  assert.ok(parseArgs(['--release-pr', '--post-pending']).error)
  const lines = []
  const d = realDeps({ state: path.resolve('/w/state.json') }, repoRoot, { start: { platform: 'linux', spawnChild: (bin, args) => { lines.push(args); return { on() {}, unref() {}, pid: 7 } } } })
  d.startDaemon({ state: '/w/s.json', interval: 120, releasePr: true })
  d.startDaemon({ state: '/w/s.json', interval: 120, releasePr: false })
  assert.deepEqual(lines.map(a => a.includes('--release-pr')), [true, false])
})
