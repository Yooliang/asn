import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTO_RELEASE_EVERY_MS, STUCK_ROUNDS_TO_POST, autoReleaseRound } from '../../../release/release_auto.mjs'
import { ALERT_CAUSES, alertPathOf, makeAlerts, makePost, parseArgs } from '../../../release/auto_publish.mjs'

const world = sendStatus => {
  const files = new Map()
  let clock = 1000
  const opts = { state: 'x/state.json', room: 'room1' }
  const deps = {
    log: () => {}, now: () => clock, git: () => {}, gh: () => {},
    asnCli: () => ({ status: sendStatus, stdout: '', stderr: '拒絕：找不到呼叫者所屬的 Claude 視窗' }),
    readFile: p => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) },
    writeFile: (p, s) => files.set(p, String(s)),
    rename: (a, b) => { files.set(b, files.get(a)); files.delete(a) },
    unlink: p => files.delete(p),
    mkdir: () => {},
  }
  const post = makePost(opts, deps, makeAlerts(opts, deps))
  const round = result => { clock += AUTO_RELEASE_EVERY_MS; autoReleaseRound(opts, deps, post, { run: () => result }) }
  const alerts = () => (files.has(alertPathOf(opts)) ? JSON.parse(files.get(alertPathOf(opts))).alerts : {})
  return { round, alerts }
}

test('#4567：自動發版「卡住了」貼不出去時寫進告警檔', () => {
  const w = world(2)
  for (let i = 0; i < STUCK_ROUNDS_TO_POST; i++) w.round({ status: 'blocked', number: 7, text: '版本 PR #7 還不能自動合併：秘密原文' })
  const a = w.alerts()['auto-release-notice']
  assert.equal(a.status, 'active')
  assert.match(a.message, /卡住了.*版本 PR #7/)
  assert.doesNotMatch(a.message, /秘密原文/)
})

test('#4567：出錯與結果通知貼不出去各留一行，可用 --ack-alert 清', () => {
  const w = world(2)
  w.round({ status: 'error', text: '更新主線失敗：秘密原文' })
  w.round({ status: 'tagged', version: '0.3.33', text: '版本 0.3.33 已打標籤' })
  const lines = w.alerts()['auto-release-notice'].message.split('\n')
  assert.equal(lines.length, 2)
  assert.match(lines[0], /出錯/)
  assert.match(lines[1], /結果.*0\.3\.33/)
  assert.equal(parseArgs(['--ack-alert', 'auto-release-notice']).error, null)
  assert.ok(!ALERT_CAUSES.includes('auto-release-notice'), '只寫告警檔，不在送後台的類別裡')
})

test('#4567：貼得出去就不留告警', () => {
  const w = world(0)
  w.round({ status: 'error', text: '出錯' })
  assert.deepEqual(w.alerts(), {})
})
