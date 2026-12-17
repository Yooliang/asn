// #2378：alert.json 讀改寫要拿鎖，兩個寫入者交錯時後寫的不能蓋掉先寫的；
// 另外補 resolveIfDrained「佇列沒空就不標恢復」的守門（#2371 二審提出）。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { makeAlerts } from '../../../release/auto_publish.mjs'
import { env, opts, ALERT, alertOf, STATE } from '../helpers/auto-publish-env.mjs'

const LOCK = `${ALERT}.lock`

test('#2378 兩個寫入者交錯：先寫的拿著鎖時後寫的先不寫、記 log，鎖放掉後重寫兩邊都留得住', () => {
  const e = env({ alive: [4242] })
  const other = { ...e.deps, pid: 9999 }
  const origRename = e.deps.rename
  let tried = false
  e.deps.rename = (a, b) => {
    origRename(a, b)
    if (b === ALERT && !tried) {
      tried = true
      makeAlerts(opts, other).raise('daemon-dead', 'not-running', '另一邊的告警')
    }
  }
  makeAlerts(opts, e.deps).raise('post-failed', 'post-failed', '先寫的告警', 'desktop@0.2.99')
  assert.ok(tried)
  assert.ok(e.calls.logs.some((l) => l.includes('告警檔正被 pid 4242 寫')), '拿不到鎖要記 log')
  assert.equal(alertOf(e).alerts['daemon-dead'], undefined, '拿不到鎖的那次不能寫進去')
  assert.equal(alertOf(e).alerts['post-failed'].status, 'active')
  assert.ok(!e.fsMap.has(LOCK), '寫完要還鎖')
  makeAlerts(opts, other).raise('daemon-dead', 'not-running', '另一邊的告警')
  assert.equal(alertOf(e).alerts['daemon-dead'].status, 'active', '鎖放掉後重寫要成功')
  assert.equal(alertOf(e).alerts['post-failed'].status, 'active', '先寫的不能被蓋掉')
  assert.ok(!e.fsMap.has(LOCK))
})

test('#2378 resolveIfDrained：來源清單空了但佇列還有一筆，告警維持 active', () => {
  const e = env()
  const alerts = makeAlerts(opts, e.deps)
  alerts.raise('post-failed', 'post-failed', '貼群組失敗', 'desktop@0.2.99')
  const r = alerts.resolveIfDrained('post-failed', ['desktop@0.2.99'], () => false)
  assert.deepEqual(r, { remain: 0, resolved: false })
  assert.equal(alertOf(e).alerts['post-failed'].status, 'active')
})

test('#2378 resolveIfDrained：來源清單空且佇列也空，才標 resolved', () => {
  const e = env()
  const alerts = makeAlerts(opts, e.deps)
  alerts.raise('post-failed', 'post-failed', '貼群組失敗', 'desktop@0.2.99')
  const r = alerts.resolveIfDrained('post-failed', ['desktop@0.2.99'], () => true)
  assert.deepEqual(r, { remain: 0, resolved: true })
  assert.equal(alertOf(e).alerts['post-failed'].status, 'resolved')
  assert.ok(!e.fsMap.has(path.join(path.dirname(STATE), 'alert.json.lock')))
})

test('#2378 拿不到鎖先短暫重試：對方寫完放鎖後這筆告警要寫得進去，不丟掉', () => {
  const e = env({ alive: [4242] })
  const other = { ...e.deps, pid: 9999 }
  e.fsMap.set(LOCK, '4242\n' + String(Date.parse('2026-11-21T10:00:00Z')))
  let waits = 0
  other.waitMs = () => { waits++; e.fsMap.delete(LOCK) }
  makeAlerts(opts, other).raise('daemon-dead', 'not-running', '重試後寫入的告警')
  assert.ok(waits >= 1, '拿不到鎖要先等一下再重試，不能直接丟掉')
  assert.equal(alertOf(e).alerts['daemon-dead'].status, 'active')
  assert.ok(!e.fsMap.has(LOCK), '寫完要還鎖')
})
