import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { normalizeLaunchPrefs } from '../../ui/lib/launch/launch-prefs.mjs'
import { settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = rel => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const LABEL = '遠端控制（Remote Control，/rc）'

const state = launch => ({
  status: 'online', hasUpload: false, avBusy: false, avMsg: '', version: '9.9.9',
  notify: { toast: true, msg: true, nudge: true, file: true }, skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'left', toolbar: 'top', bubble: 'none', tabDim: 'device', groupDim: 'status',
  closeTo: 'tray', trayOk: true, autostart: { supported: true, on: false, busy: false },
  autoCheck: true, upd: { checking: false, installing: false, manual: '', status: { tone: 'ok', head: '已是最新版', lines: [] } },
  launch: { tools: [], maxPerHour: 6, cwdList: [], cwdSuggest: [], cwdMsg: '', msg: '', ...launch },
  accounts: { list: [], current: null, remote: { devices: [], list: [] } },
  devices: [],
})
const box = m => m.findAll('button.asn-toggle[role=switch]').find(e => e.getAttribute('aria-label') === LABEL)

test('#4111 進階設定 Claude 這台電腦有遠端控制開關，沒存過就是關；啟動設定不再有（#2718）', () => {
  const m = mountComponent(SettingsPanel, { st: state({}), catKey: 'advanced:claude' })
  try {
    assert.ok(box(m), '找得到開關')
    assert.equal(box(m).getAttribute('aria-checked'), 'false')
    assert.equal(m.findAll('input[type="checkbox"]').filter(e => e.getAttribute('aria-label') === LABEL).length, 0, '不再用勾選框（#2718）')
  } finally { m.unmount() }
})

test('#2426 存成開的就開著；按開關各送出 launch-remote-control 與結果', async () => {
  const m = mountComponent(SettingsPanel, { st: state({ claudeRemoteControl: true }), catKey: 'advanced:claude' })
  try {
    assert.equal(box(m).getAttribute('aria-checked'), 'true')
    await m.trigger(box(m), 'click')
    assert.deepEqual(m.emitted('act'), [['launch-remote-control', false]])
  } finally { m.unmount() }
  const n = mountComponent(SettingsPanel, { st: state({}), catKey: 'advanced:claude' })
  try {
    await n.trigger(box(n), 'click')
    assert.deepEqual(n.emitted('act'), [['launch-remote-control', true]])
  } finally { n.unmount() }
})

test('#4111 狀態還沒有 launch 時進階 Claude 頁照樣畫得出來，遠端控制關著', () => {
  const s = state({})
  delete s.launch
  const m = mountComponent(SettingsPanel, { st: s, catKey: 'advanced:claude' })
  try {
    assert.ok(box(m), '找得到開關')
    assert.equal(box(m).getAttribute('aria-checked'), 'false')
  } finally { m.unmount() }
})

test('#4111 啟動設定與手機進階設定都不顯示遠端控制', () => {
  const m = mountComponent(SettingsPanel, { st: state({}), catKey: 'launch' })
  try { assert.equal(box(m), undefined) } finally { m.unmount() }
  const p = mountComponent(SettingsPanel, { st: state({}), catKey: 'advanced:claude', phone: true })
  try { assert.equal(box(p), undefined) } finally { p.unmount() }
})

test('#2426 預設值：沒存過、不是 true 一律關', () => {
  assert.equal(normalizeLaunchPrefs(null).claudeRemoteControl, false)
  assert.equal(normalizeLaunchPrefs({ claudeRemoteControl: 'yes' }).claudeRemoteControl, false)
  assert.equal(normalizeLaunchPrefs({ claudeRemoteControl: true }).claudeRemoteControl, true)
})

test('#2426 接線：list.js 寫進啟動偏好並存檔、畫面狀態帶值、設定值清單同名', () => {
  const js = read('ui/pages/list/list.js')
  assert.match(js, /case 'launch-remote-control': await saveLaunchPrefs\(\(\) => \(\{ claudeRemoteControl: value === true \}\)\); break/)
  assert.match(js, /claudeRemoteControl: launchPrefs\.claudeRemoteControl === true/)
  assert.ok(settingNeeds('launch-remote-control').includes('hostAgents'))
  assert.ok(settingNeeds('file.launch-prefs.claudeRemoteControl').includes('hostAgents'))
  assert.deepEqual(settingNeeds('app.claude-remote-control'), [])
  assert.match(read('../docs/設定值清單.md'), /\| `launch-remote-control` `file\.launch-prefs\.claudeRemoteControl` \|/)
})
