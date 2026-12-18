import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RELEASE_PR_EVERY_MS, releasePrRound } from '../../../release/release_pr_launch.mjs'
import { BLOCKED_NOTICE_MS, makeAlerts, makePost, runOnce } from '../../../release/auto_publish.mjs'
import { LOCK, T0, alertOf, env, lk, opts, postFails } from '../helpers/auto-publish-env.mjs'

const notices = e => alertOf(e).alerts['auto-release-notice']

test('#5208：發版線「沒開成」貼不出去時寫進告警檔，每輪重試不重複加行', () => {
  const e = env()
  postFails(e)
  const post = makePost(opts, e.deps, makeAlerts(opts, e.deps))
  for (let i = 0; i < 3; i++) {
    e.clock.t += RELEASE_PR_EVERY_MS
    releasePrRound(opts, e.deps, post, { run: () => ({ status: 1, stdout: '', stderr: '子程序原文' }) })
  }
  const a = notices(e)
  assert.equal(a?.status, 'active')
  assert.deepEqual(a.message.split('\n'), ['發版線的「沒開成」通知沒貼到群組，內容看 auto-publish.log'])
  assert.equal(a.count, 3, '三輪都重貼過、都寫了告警')
})

test('#5208：自動發佈「被鎖住」貼不出去時寫進告警檔', async () => {
  const e = env({ files: { [LOCK]: lk(777, T0) }, alive: [777] })
  postFails(e)
  await runOnce(opts, e.deps)
  e.clock.t = T0 + BLOCKED_NOTICE_MS + 1000
  assert.equal((await runOnce(opts, e.deps)).outcome, 'locked')
  const a = notices(e)
  assert.equal(a?.status, 'active')
  assert.deepEqual(a.message.split('\n'), ['自動發佈的「被鎖住」通知沒貼到群組，內容看 auto-publish.log'])
  assert.ok(!e.calls.ops.some(o => o.includes('.notices.json')), '沒持鎖時照樣不碰 notices 檔')
})

test('#5208：兩句貼得出去就不留告警', async () => {
  const e = env()
  const post = makePost(opts, e.deps, makeAlerts(opts, e.deps))
  e.clock.t += RELEASE_PR_EVERY_MS
  releasePrRound(opts, e.deps, post, { run: () => ({ status: 1, stdout: '', stderr: 'x' }) })
  const locked = env({ files: { [LOCK]: lk(777, T0) }, alive: [777] })
  await runOnce(opts, locked.deps)
  locked.clock.t = T0 + BLOCKED_NOTICE_MS + 1000
  await runOnce(opts, locked.deps)
  for (const w of [e, locked]) {
    assert.equal(w.calls.posts.length, 1)
    assert.ok(!w.fsMap.has('/w/alert.json'))
  }
})
