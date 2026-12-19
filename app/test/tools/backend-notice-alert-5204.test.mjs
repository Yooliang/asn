import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BACKEND_EVERY_MS, backendRound } from '../../../release/backend_launch.mjs'
import { alertPathOf, makeAlerts, makePost } from '../../../release/auto_publish.mjs'

const REFUSED = '拒絕：找不到呼叫者所屬的 Claude 視窗'

const world = sendStatus => {
  const files = new Map()
  const logs = []
  let clock = 1000
  const opts = { state: 'x/state.json', room: 'room1' }
  const deps = {
    log: s => logs.push(s), now: () => clock,
    asnCli: () => ({ status: sendStatus, stdout: '', stderr: REFUSED }),
    readFile: p => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) },
    writeFile: (p, s) => files.set(p, String(s)),
    rename: (a, b) => { files.set(b, files.get(a)); files.delete(a) },
    unlink: p => files.delete(p),
    mkdir: () => {},
  }
  const post = makePost(opts, deps, makeAlerts(opts, deps))
  const round = result => { clock += BACKEND_EVERY_MS; backendRound(opts, deps, post, { run: () => result }) }
  const alerts = () => (files.has(alertPathOf(opts)) ? JSON.parse(files.get(alertPathOf(opts))).alerts : {})
  return { round, alerts, logs }
}

test('#5204：後台部署「沒做成」貼不出去時寫進告警檔，每輪重試不重複加行', () => {
  const w = world(2)
  for (let i = 0; i < 3; i++) w.round({ status: 1, stdout: '', stderr: 'token sbp_abcdef123' })
  const a = w.alerts()['auto-release-notice']
  assert.equal(a?.status, 'active')
  assert.deepEqual(a.message.split('\n'), ['後台自動部署的「沒做成」通知沒貼到群組，內容看 auto-publish.log'])
  assert.equal(a.count, 3, '三輪都重貼過、都寫了告警')
  assert.ok(w.logs.some(l => l.includes(REFUSED)), 'log 留下貼不出去的原文')
})

test('#5204：後台部署「要人處理」貼不出去時寫進告警檔，不帶原因原文', () => {
  const w = world(2)
  for (let i = 0; i < 2; i++) w.round({ status: 0, stdout: 'ASN_BACKEND_BLOCKED 某支要擁有者同意\n', stderr: '' })
  const a = w.alerts()['auto-release-notice']
  assert.equal(a?.status, 'active')
  assert.deepEqual(a.message.split('\n'), ['後台自動部署的「要人處理」通知沒貼到群組，內容看 auto-publish.log'])
})

test('#5204：貼得出去就不留告警；部署成功的通知不寫告警', () => {
  const ok = world(0)
  ok.round({ status: 1, stdout: '', stderr: 'x' })
  assert.deepEqual(ok.alerts(), {})
  const refused = world(2)
  refused.round({ status: 0, stdout: 'ASN_BACKEND_DEPLOYED 1234abcd 資料庫\n', stderr: '' })
  assert.deepEqual(refused.alerts(), {})
})

test('#2022 帶 --dry-run-only 時後台部署仍真跑（不傳 --dry-run 給子程序）', () => {
  const seen = []
  let clock = 1000
  const deps = { log: () => {}, now: () => clock }
  clock += BACKEND_EVERY_MS
  backendRound({ dryRunOnly: true }, deps, () => true, { run: (_d, o) => { seen.push(o.dryRun); return { status: 0, stdout: '', stderr: '' } } })
  assert.deepEqual(seen, [false])
})
