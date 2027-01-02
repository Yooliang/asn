import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jsSource } from '../helpers/js-module.mjs'
import { CLOUD_OFF, CLOUD_OK, CLOUD_ON, PC_OFF, PC_ON, launchersBody, ls, openDialog, page, pd, reasonOf, reportLater, shownNodes } from '../helpers/cloud-launch-rig-8953.mjs'

const { launchDevices, machinesByNode } = await import('../../ui/lib/mobile/mobile-launch.mjs')
const { buildDeviceTree } = await import('../../ui/lib/device/device-tree.mjs')
const { OFFLINE_REASON } = await import('../../ui/lib/partner/partner-launch-ui.mjs')

const phoneKeys = () => launchDevices(page.friends.value, { selfNode: 'self', nodeNames: page.nodeNames.value, nodeOrder: page.nodeOrder.value, removed: [], machines: machinesByNode(launchersBody()), loaded: true, signedIn: true, cloudOnline: page.cloudOnline.value }).map(d => d.key)

test('#8953 開新夥伴第 1 頁：沒回報啟動項目的雲端代理不列，不管在線或離線；一般電腦離線照舊反灰', async t => {
  assert.deepEqual(page.friends.value.filter(f => f.cloudNode === true).map(f => f.node).sort(), [CLOUD_OFF, CLOUD_ON, CLOUD_OK].sort(), '前提：三個雲端代理都認得出是雲端代理')
  await openDialog(t)
  assert.deepEqual(shownNodes().sort(), [CLOUD_OK, PC_OFF, PC_ON].sort())
  assert.equal(reasonOf(PC_OFF), OFFLINE_REASON, '離線的一般電腦還在，照舊寫原因')
  assert.equal(reasonOf(PC_ON), '')
  assert.equal(reasonOf(CLOUD_OK), '', '回報了啟動項目、能開的雲端代理照常列、能選')
})

test('#8953 雲端代理之後回報了啟動項目，就照常列出來', async t => {
  await openDialog(t)
  assert.ok(!shownNodes().includes(CLOUD_ON), '前提：回報前沒有列')
  await reportLater(t, CLOUD_ON)
  assert.ok(shownNodes().includes(CLOUD_ON))
  assert.equal(reasonOf(CLOUD_ON), '')
})

test('#8953 手機的設備清單與電腦的對話框列的是同一批設備', async t => {
  await openDialog(t)
  assert.deepEqual(phoneKeys().sort(), shownNodes().sort())
  assert.ok(!phoneKeys().includes(CLOUD_ON) && !phoneKeys().includes(CLOUD_OFF))
})

test('#8953 對話框以外的設備清單照舊：設備頁與帳號、語音用的清單仍有雲端代理', () => {
  const tree = buildDeviceTree({ friends: page.friends.value, nodeNames: page.nodeNames.value, realNames: page.realNames?.value, nodeKinds: page.nodeKinds.value, nodeOrder: page.nodeOrder.value, removed: [], selfNode: 'self' })
  assert.ok([CLOUD_ON, CLOUD_OFF].every(n => tree.some(d => d.key === n)), '設備頁')
  assert.ok([CLOUD_ON, CLOUD_OFF].every(n => pd.launchDeviceRowsList.value.some(d => d.key === n)), '對話框以外共用的清單')
})

test('#8953 頁面第 1 頁用的是過濾後的清單', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /launchDeviceRows: partnerDeviceRows\b/)
})
