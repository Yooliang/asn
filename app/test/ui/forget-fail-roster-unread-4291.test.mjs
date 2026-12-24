import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { Window } from 'happy-dom'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const require = createRequire(import.meta.url)
const win = new Window({ url: 'http://localhost/' })
const Vue = new Function('window', 'document', 'navigator', `${fs.readFileSync(require.resolve('vue/dist/vue.global.prod.js'), 'utf8')}\nreturn Vue`)(win, win.document, win.navigator)
for (const k of ['setInterval', 'setTimeout']) {
  const real = globalThis[k]
  globalThis[k] = (...a) => { const t = real(...a); t.unref?.(); return t }
}
for (const k of ['window', 'document', 'navigator']) Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true })
globalThis.Vue = Vue
const broken = new Set(['relay_list', 'relay_inbox'])
let knownReply = { peers: [] }
const invoke = async cmd => {
  if (broken.has(cmd)) throw new Error('io')
  if (cmd === 'relay_list') return { members: [] }
  if (cmd === 'relay_inbox') return { messages: [] }
  if (cmd === 'device_known_list') return knownReply
  return cmd === 'startup_info' ? { node: 'self', version: 'test' } : null
}
globalThis.__TAURI__ = win.__TAURI__ = { core: { invoke } }

const { known, forgetKnown } = await import('../../ui/pages/list/launch-state.mjs')
const { core, rosterUnread } = await import('../../ui/pages/list/core-roster.mjs')
const { SettingsPanel, SETTING_OPS } = await import('../../ui/lib/settings/settings-panel.mjs')
const { narrowPanelProps } = await import('../../ui/lib/roster/narrow-settings.mjs')
const { KNOWN_PEER_FAILED_TEXT } = await import('../../ui/lib/notice/plain-errors.mjs')
const { withIdentity } = await import('../helpers/with-identity.mjs')
;(await import('../../ui/lib/i18n/lang.mjs')).setLang('zh-Hant')

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setImmediate(r)); await m.nextTick() } }
const DEV = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, vendors: [], buddies: [], ...o })
const devices = () => [DEV('H', '這台電腦', { self: true }), DEV('W', '工作機')]
const OLD = { node: 'old-node', label: '舊筆電', name: '舊筆電', fingerprint: 'abcd1234', firstSeenMs: 0, firstSeen: '' }
const knownSt = o => ({ peers: [OLD], forgotten: [], busy: false, error: '', listError: '', ownFp: '', forgetFail: null, ...o })
const mountDevices = st => mountComponent(SettingsPanel, { catKey: 'devices', st, meAv: '' })
const failLines = m => m.findAll('.asn-status.k-fail').map(e => e.textContent)
const unreadLines = m => m.findAll('.asn-status.k-unreadable').map(e => e.textContent)
const forgetLine = '忘記「舊筆電」沒有成功，請稍後再試。'
const othersLine = '暫時讀不到其他電腦，請重試。'

test('#4291 夥伴名單一開始就讀不到要記下來：連線本來就斷著也要通知畫面，讀到就收掉', async () => {
  await core.pull('manual')
  assert.equal(core.snapshot().conn, 'off')
  assert.equal(rosterUnread.value, false)
  await core.refreshRoster()
  assert.equal(rosterUnread.value, true)
  broken.delete('relay_list')
  await core.refreshRoster()
  assert.equal(rosterUnread.value, false)
  broken.add('relay_list')
  await core.refreshRoster()
  assert.equal(rosterUnread.value, false, '讀到過一次之後清單上有資料，不寫這一行')
})

test('#4291 設備清單：讀不到其他電腦要寫出來，「重試」重抓名單', async () => {
  const phone = { ...narrowPanelProps({ kind: 'acct' }, { phone: true, acctTab: 'devices' }), meAv: '' }
  for (const props of [{ catKey: 'devices', meAv: '' }, phone]) {
    const m = mountComponent(SettingsPanel, { ...props, st: { devices: devices(), rosterUnread: true } })
    try {
      await settle(m)
      assert.equal(unreadLines(m).length, 1)
      assert.ok(unreadLines(m)[0].includes(othersLine))
      await m.trigger(m.find('.asn-status-retry'), 'click')
      assert.equal(m.emitted('act').filter(a => a[0] === 'roster-refresh').length, 1)
    } finally { m.unmount() }
  }
  const quiet = mountDevices({ devices: devices(), rosterUnread: false })
  try {
    await settle(quiet)
    assertNoEl(quiet, '.asn-status.k-unreadable')
  } finally { quiet.unmount() }
  assert.ok(SETTING_OPS.includes('roster-refresh'))
  const list = read('ui/pages/list/list.js')
  assert.match(list, /case 'roster-refresh': await core\.refreshRoster\(\); break/)
  assert.match(list, /rosterUnread: rosterUnread\.value/)
})

test('#4291 電腦版「忘記」失敗：清單上寫哪一台沒忘記成功，下一次成功就收掉', async () => {
  broken.add('device_known_forget')
  await forgetKnown('old-node')
  assert.deepEqual({ ...known.forgetFail }, { node: 'old-node', why: KNOWN_PEER_FAILED_TEXT })
  const m = mountDevices({ devices: devices(), known: knownSt({ error: known.error, forgetFail: known.forgetFail }) })
  try {
    await settle(m)
    assert.equal(failLines(m).filter(t => t.includes(forgetLine)).length, 1)
  } finally { m.unmount() }
  assert.match(read('ui/pages/list/list.js'), /known: known\.shown \? \{[^}]*forgetFail: known\.forgetFail[^}]*\} : null/)
  broken.delete('device_known_forget')
  await forgetKnown('old-node')
  assert.equal(known.forgetFail, null)
})

test('#4291 沒忘記成功的不是「已移除」那一列（詳情頁的重新認）：清單不多寫', async () => {
  const st = { devices: devices(), known: knownSt({ forgetFail: { node: 'W', why: KNOWN_PEER_FAILED_TEXT } }) }
  const m = mountDevices(st)
  try {
    await settle(m)
    assert.equal(failLines(m).filter(t => t.includes('沒有成功')).length, 0)
  } finally { m.unmount() }
})

test('#4291 紀錄壞了的忘記失敗照原句寫', async () => {
  const why = '記住的設備紀錄壞了，請告訴開發團隊。'
  const m = mountDevices({ devices: devices(), known: knownSt({ forgetFail: { node: 'old-node', why } }) })
  try {
    await settle(m)
    assert.equal(failLines(m).filter(t => t.includes(why)).length, 1)
    assert.equal(failLines(m).filter(t => t.includes(forgetLine)).length, 0)
  } finally { m.unmount() }
})
