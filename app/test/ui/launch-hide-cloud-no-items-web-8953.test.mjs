import assert from 'node:assert/strict'
import { test } from 'node:test'

import '../helpers/list-page-rig.mjs'
const { makeHost, setHost } = await import('../../ui/lib/core/host.mjs')
setHost({ ...makeHost(), kind: 'web' })
const { caps, shellKind } = await import('../../ui/shells/current-shell.mjs')
const { CLOUD_OFF, CLOUD_OK, CLOUD_ON, PC_OFF, PC_ON, openDialog, reasonOf, reportLater, shownNodes } = await import('../helpers/cloud-launch-rig-8953.mjs')
const { OFFLINE_REASON } = await import('../../ui/lib/partner/partner-launch-ui.mjs')

test('#8953 網頁：前提是真的跑在網頁的外殼', () => {
  assert.equal(shellKind, 'web')
  assert.equal(caps.hostAgents, false)
})

test('#8953 網頁：開新夥伴第 1 頁不列沒回報啟動項目的雲端代理，一般電腦離線照舊反灰', async t => {
  await openDialog(t)
  assert.deepEqual(shownNodes().sort(), [CLOUD_OK, PC_OFF, PC_ON].sort())
  assert.ok(!shownNodes().includes(CLOUD_ON) && !shownNodes().includes(CLOUD_OFF))
  assert.equal(reasonOf(PC_OFF), OFFLINE_REASON)
  assert.equal(reasonOf(CLOUD_OK), '')
})

test('#8953 網頁：雲端代理之後回報了啟動項目，就照常列出來', async t => {
  await openDialog(t)
  assert.ok(!shownNodes().includes(CLOUD_ON))
  await reportLater(t, CLOUD_ON)
  assert.ok(shownNodes().includes(CLOUD_ON))
})
