import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { LAUNCH_PREFS_UNREAD, bumpRecentCwd, clampMaxPerHour, launchPrefsToSave, normalizeLaunchPrefs } from '../../ui/lib/launch/launch-prefs.mjs'
import { numberBoxValue } from '../../ui/lib/settings/number-box.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'

const src = fs.readFileSync(new URL('../../ui/pages/list/launch-state.mjs', import.meta.url), 'utf8')
const cut = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); assert.ok(i >= 0 && j > i, `${from} … ${to}`); return src.slice(i, j).replaceAll('export ', '') }
const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')

const SAVED = { cwdAllow: ['D:\\work', 'D:\\demo'], recentCwd: ['D:\\work'], maxPerHourSet: 3, claudeRemoteControl: false }
const fail = (message, code) => Object.assign(new Error(message), code ? { code } : {})

function desk({ reads, set = async () => {} }) {
  let disk = structuredClone(SAVED)
  const launchSetupApi = {
    launchPrefsGet: async () => { const r = reads.shift(); if (r instanceof Error) throw r; return structuredClone(r ?? disk) },
    launchPrefsSet: async prefs => { await set(); disk = structuredClone(prefs) },
    launchCwdAdd: async p => { await set(); disk = { ...disk, cwdAllow: [...disk.cwdAllow, p] }; return p },
  }
  const ref = value => ({ value })
  const d = { launchPrefs: normalizeLaunchPrefs(null), launchCwdMsg: ref(''), launchMsg: ref('') }
  const body = `${cut('let launchPrefsRead', 'export function defaultCwdAllowFromCli')}\n${cut('export async function saveLaunchPrefs', 'export const cwdReason')}\n${cut('export async function addSuggestedCwd', 'export async function removeLaunchCwd')}\nreturn { loadLaunchPrefs, saveLaunchPrefs, addSuggestedCwd, launchPrefsUnread }`
  const fns = new Function('ref', 'launchSetupApi', 'launchPrefs', 'launchCwdMsg', 'launchMsg', 'normalizeLaunchPrefs', 'launchPrefsToSave', 'LAUNCH_PREFS_UNREAD', 'plainMessage', 'cwdReason', 'stateLog', 'console', 't', body)(
    ref, launchSetupApi, d.launchPrefs, d.launchCwdMsg, d.launchMsg, normalizeLaunchPrefs, launchPrefsToSave, LAUNCH_PREFS_UNREAD, e => e.message, e => e.message, { cwdAdded() {}, cwdRejected() {} }, { info() {} }, t)
  return { ...d, ...fns, disk: () => disk }
}

const busy = () => fail('啟動設定暫時讀不到（可能被其他程式占用），請稍後再試', 'settings:unreadable')
const CHANGES = {
  每小時上限: d => d.saveLaunchPrefs(() => ({ maxPerHour: 5, maxPerHourSet: 5 })),
  遠端控制: d => d.saveLaunchPrefs(() => ({ claudeRemoteControl: true })),
  開成一位後記最近資料夾: d => d.saveLaunchPrefs(p => ({ recentCwd: bumpRecentCwd(p, 'D:\\new').recentCwd })),
  加入建議的資料夾: d => d.addSuggestedCwd('D:\\new'),
}

test('#7390 啟動設定讀不到：四種會存檔的動作都不存，寫明原因，原本的資料夾還在', async () => {
  for (const [name, change] of Object.entries(CHANGES)) {
    const d = desk({ reads: [busy(), busy()] })
    await d.loadLaunchPrefs()
    assert.equal(d.launchPrefsUnread.value, true, name)
    await change(d)
    assert.deepEqual(d.disk(), SAVED, name)
    assert.equal(d.launchMsg.value || d.launchCwdMsg.value, LAUNCH_PREFS_UNREAD, name)
  }
})

test('#7390 第一次讀不到、按下去時讀得到了：先補讀再存，資料夾清單照舊在', async () => {
  for (const [name, change] of Object.entries(CHANGES)) {
    const d = desk({ reads: [fail('操作逾時')] })
    await d.loadLaunchPrefs()
    await change(d)
    assert.equal(d.launchPrefsUnread.value, false, name)
    assert.deepEqual(d.disk().cwdAllow.slice(0, 2), SAVED.cwdAllow, name)
    assert.notDeepEqual(d.disk(), SAVED, `${name}：有存進去`)
  }
})

test('#7390 讀過之後又讀不到：手上的可能已經舊了，存之前也要補讀', async () => {
  const d = desk({ reads: [{ ...SAVED, cwdAllow: ['D:\\work'] }, busy()] })
  await d.loadLaunchPrefs()
  await d.loadLaunchPrefs()
  await d.saveLaunchPrefs(() => ({ claudeRemoteControl: true }))
  assert.deepEqual(d.disk().cwdAllow, SAVED.cwdAllow)
})

test('#7390 設定檔壞掉照舊可以改；存失敗時畫面回到原本的值', async () => {
  const bad = desk({ reads: [fail('啟動設定檔損毀，這次先用預設值', 'settings:corrupt')] })
  await bad.loadLaunchPrefs()
  assert.equal(bad.launchPrefsUnread.value, false)
  await bad.saveLaunchPrefs(() => ({ maxPerHour: 5, maxPerHourSet: 5 }))
  assert.equal(bad.disk().maxPerHourSet, 5)

  const d = desk({ reads: [], set: async () => { throw new Error('磁碟滿了') } })
  await d.loadLaunchPrefs()
  await d.saveLaunchPrefs(() => ({ claudeRemoteControl: true }))
  assert.equal(d.launchPrefs.claudeRemoteControl, false)
  assert.equal(d.launchMsg.value, '安全性沒有存成功：磁碟滿了')
})

test('#7390 每小時上限：超出範圍顯示實際存的、清空回原本的數字；讀不到時不寫「還沒有加入資料夾」', async t => {
  assert.deepEqual(['99', '-3', '7.6', '', '  '].map(v => numberBoxValue(v, 20, clampMaxPerHour)), [20, 1, 8, 20, 20])
  const launch = { tools: [], cwdList: [], cwdSuggest: [], cwdMsg: '', msg: '', maxPerHour: 20, claudeRemoteControl: false, unread: true }
  let st = null
  const m = mountComponent(SettingsPanel, V => ({ catKey: 'security', caps: capsDesktop, st: st = V.reactive({ launch, bridge: null, accounts: null }) }))
  t.after(() => m.unmount())
  const box = () => m.find('.launch-max input')
  for (const typed of ['99', '', '5']) {
    await m.trigger(box(), 'change', { value: typed })
    assert.equal(box().value, '20', `打「${typed}」：還沒存成功之前顯示原本的數字`)
  }
  assert.deepEqual(m.emitted('act').filter(([op]) => op === 'launch-max'), [['launch-max', 5]])
  st.launch.maxPerHour = 5
  await m.nextTick()
  assert.equal(box().value, '5', '存成功後換成新的數字')
  assert.doesNotMatch(m.find('.launch-cwds').textContent, /還沒有加入資料夾/)
  assert.match(m.find('.launch-cwds').textContent, /暫時讀不到/)
})

test('#7390 打開安全性頁時，還沒讀到就再讀一次', () => {
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  const shown = list.slice(list.indexOf('const settingShown = k => {'))
  assert.match(shown.slice(0, shown.indexOf('\n    }\n')), /if \(k === SECURITY_KEY\) void ensureLaunchPrefs\(\)/)
})
