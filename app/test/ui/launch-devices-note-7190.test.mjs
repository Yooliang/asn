import test from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import { latestCall } from '../../ui/lib/core/latest-call.mjs'
import { splitMachines } from '../../ui/lib/device/remote-machines.mjs'
import { LAUNCH_DEVICES_TEXT, OFFLINE_REASON, launchDisableReason } from '../../ui/lib/partner/partner-launch-ui.mjs'

const ctx = over => ({ hosts: false, selfNode: 'phone', partnerModels: [], remoteLaunchers: {}, remoteMachines: {}, ...over })

test('#7190 還在查、查失敗、真的沒回報：每台寫的原因不一樣', () => {
  assert.equal(launchDisableReason('pc', ctx({ launchersSeen: 'loading' })), LAUNCH_DEVICES_TEXT.loading)
  assert.equal(launchDisableReason('pc', ctx({ launchersSeen: 'failed' })), LAUNCH_DEVICES_TEXT.failed)
  assert.equal(launchDisableReason('pc', ctx({ launchersSeen: 'ok' })), '這台設備尚未回報啟動設定')
  assert.equal(launchDisableReason('pc', ctx()), '這台設備尚未回報啟動設定')
  assert.equal(launchDisableReason('pc', ctx({ launchersSeen: 'loading', friends: [] })), OFFLINE_REASON, '離線的照舊先講離線')
  assert.equal(launchDisableReason('pc', ctx({ launchersSeen: 'ok', remoteLaunchers: { pc: { profiles: [{ id: 'claude' }] } } })), '')
})

test('#7190 查各台設定：第一次失敗記成查不到，查到過之後再失敗不蓋掉', async () => {
  const src = jsSource('ui/pages/list/launch-state.mjs')
  const at = src.indexOf('const loadLaunchers = latestCall({')
  const body = src.slice(at, src.indexOf('\n})', at) + 3)
  const launchersSeen = { value: src.match(/launchersSeen = ref\('(\w+)'\)/)[1] }, remoteLaunchers = {}, remoteMachines = {}, noted = []
  let fail = true
  const launchApi = { launchers: async () => { if (fail) throw new Error('連不上'); return { machines: [{ node: 'pc', launcher: { profiles: [] } }] } } }
  const load = new Function('latestCall', 'launchApi', 'splitMachines', 'remoteLaunchers', 'remoteMachines', 'launchersSeen', 'noteLaunchers', `${body}; return loadLaunchers`)(latestCall, launchApi, splitMachines, remoteLaunchers, remoteMachines, launchersSeen, e => noted.push(e))
  assert.equal(launchersSeen.value, 'loading')
  await load(); assert.equal(launchersSeen.value, 'failed')
  fail = false; await load(); assert.equal(launchersSeen.value, 'ok')
  fail = true; await load(); assert.equal(launchersSeen.value, 'ok')
  assert.equal(noted.length, 3, '查詢間隔照舊依結果調整')
})

test('#7190 打開對話框時還沒查到過就再查一次', () => {
  const src = jsSource('ui/pages/list/partner-dialog.mjs')
  const open = src.slice(src.indexOf('export function openPartnerDlg('), src.indexOf('export function pickPartnerDevice('))
  assert.match(open, /if \(launchersSeen\.value !== 'ok'\) void refreshLaunchers\(\)/)
  assert.match(src, /launchCtx = computed\(\(\) => \(\{[^\n]*launchersSeen: launchersSeen\.value/)
})
