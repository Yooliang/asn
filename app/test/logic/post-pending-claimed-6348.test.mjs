import test from 'node:test'
import assert from 'node:assert/strict'
import { backendTick } from '../../../release/auto_publish.mjs'
import { buildItem, enqueuePending } from '../../../release/post_pending.mjs'
import { CLAIM_TIMEOUT_MS, PENDING_WRITE_FAILED_FIXED } from '../../../release/post_pending_rules.mjs'
import { env, sha, opts, T0, postFails, alertOf, PENDING } from '../helpers/auto-publish-env.mjs'

const input = { kind: 'published', platform: 'linux', version: '0.2.99', commit: sha(3) }
const oldItem = (over = {}) => ({ ...buildItem({ kind: 'published', platform: 'linux', version: '0.2.99', commit: sha(7) }, T0 - 3_600_000), attempts: 3, lastError: '貼不出去', ...over })

test('#6348 同 id 換了 commit、正被認領中（沒逾時）：不取代、回 claimed 失敗，記 log', () => {
  const claimed = oldItem({ claimedBy: 99, claimedAt: new Date(T0 - CLAIM_TIMEOUT_MS + 60_000).toISOString() })
  const text = JSON.stringify({ v: 1, updatedAt: 'x', items: [claimed] })
  const e = env({ files: { [PENDING]: text } })
  const r = enqueuePending(opts, e.deps, input)
  assert.deepEqual(r, { ok: false, why: 'claimed' })
  assert.equal(e.fsMap.get(PENDING), text, '原檔不動')
  assert.ok(e.calls.logs.some((m) => m.includes('linux@0.2.99#published') && m.includes('認領中')))
})

test('#6348 認領中又來新 commit（後台部署真路徑）：佇列不動、留 pending-write-failed 告警', () => {
  const claimed = { ...buildItem({ kind: 'backend-deployed', platform: 'backend', version: 'db+fn', commit: '11111111' }, T0 - 3_600_000), claimedBy: 99, claimedAt: new Date(T0 - 60_000).toISOString() }
  const text = JSON.stringify({ v: 1, updatedAt: 'x', items: [claimed] })
  const e = env({ files: { [PENDING]: text } })
  postFails(e)
  backendTick({ ...opts, releasePr: true }, e.deps, { run: () => ({ status: 0, stdout: 'ASN_BACKEND_DEPLOYED 22222222 資料庫、relay 函式\n', stderr: '' }) })
  assert.equal(e.fsMap.get(PENDING), text, '原檔不動')
  assert.equal(alertOf(e).alerts['pending-write-failed'].status, 'active')
  assert.equal(alertOf(e).alerts['pending-write-failed'].message, PENDING_WRITE_FAILED_FIXED)
  assert.equal(alertOf(e).alerts['post-failed'].status, 'active')
})
