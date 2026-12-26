import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { normalizeLaunchPrefs } from '../../ui/lib/launch/launch-prefs.mjs'

const src = fs.readFileSync(new URL('../../ui/pages/list/launch-state.mjs', import.meta.url), 'utf8')
const cut = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert.ok(i >= 0 && j > i, `${from} … ${to}`); return src.slice(i, j).replaceAll('export ', '') }

function desk({ removeFails = false } = {}) {
  let disk = { cwdAllow: ['/home/u/proj', '/home/u/keep'], recentCwd: ['/home/u/proj', '/home/u/keep'], maxPerHourSet: 3 }
  const api = {
    launchPrefsGet: async () => structuredClone(disk),
    launchCwdRemove: async p => {
      if (removeFails) throw new Error('清單裡找不到這個資料夾')
      disk = { ...disk, cwdAllow: disk.cwdAllow.filter(x => x !== p), recentCwd: disk.recentCwd.filter(x => x !== p), cwdRemoved: [p] }
      return disk.cwdAllow
    },
  }
  const ref = value => ({ value })
  const d = { launchPrefs: normalizeLaunchPrefs(null), launchCwdMsg: ref('') }
  const body = `${cut('let launchPrefsRead', 'export function defaultCwdAllowFromCli')}\n${cut('export async function removeLaunchCwd', '\n// ')}\nreturn { loadLaunchPrefs, removeLaunchCwd }`
  const fns = new Function('ref', 'launchSetupApi', 'launchPrefs', 'launchCwdMsg', 'normalizeLaunchPrefs', 'cwdReason', 'stateLog', 'console', body)(
    ref, api, d.launchPrefs, d.launchCwdMsg, normalizeLaunchPrefs, e => e.message, { cwdRemoved() {}, cwdRejected() {} }, { info() {} })
  return { ...d, ...fns }
}

test('#8226 設定裡移除資料夾後，畫面上「最近用過」也跟著拿掉，不會再當建議', async () => {
  const d = desk()
  await d.loadLaunchPrefs()
  assert.deepEqual(d.launchPrefs.recentCwd, ['/home/u/proj', '/home/u/keep'])
  await d.removeLaunchCwd('/home/u/proj')
  assert.deepEqual(d.launchPrefs.cwdAllow, ['/home/u/keep'])
  assert.deepEqual(d.launchPrefs.recentCwd, ['/home/u/keep'])
  assert.equal(d.launchCwdMsg.value, '')
})

test('#8226 移除沒成功：說原因，清單照存檔讀回', async () => {
  const d = desk({ removeFails: true })
  await d.loadLaunchPrefs()
  await d.removeLaunchCwd('/home/u/proj')
  assert.equal(d.launchCwdMsg.value, '移除沒有成功：清單裡找不到這個資料夾')
  assert.deepEqual(d.launchPrefs.cwdAllow, ['/home/u/proj', '/home/u/keep'])
})
