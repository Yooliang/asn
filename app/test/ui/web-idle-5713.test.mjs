import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { webcrypto } from 'node:crypto'
import { WEB_IDLE_OPTIONS, createWebIdle, newWebIdleState, webIdleChoices } from '../../ui/lib/device/web-idle.mjs'
import { WEB_IDLE_TEXT } from '../../ui/lib/device/web-idle-text.mjs'
import { AsnWebIdle } from '../../ui/parts/web-idle.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { host as realHost, setHost, makeHost } from '../../ui/lib/core/host.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

globalThis.crypto ??= webcrypto

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const picked = m => m.find('select option[selected]')?.value
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

function fakeApi(over = {}) {
  const { failGet = null, failSet = null, echo = null } = over
  const calls = []
  let cur = 'value' in over ? over.value : 240
  return {
    calls,
    api: {
      getWebIdle: async () => { calls.push(['get']); if (failGet) throw failGet; return cur },
      setWebIdle: async m => { calls.push(['set', m]); if (failSet) throw failSet; cur = echo ?? m; return cur },
    },
  }
}
const flowOf = (over = {}, editable = true) => {
  const f = fakeApi(over)
  const state = newWebIdleState()
  const logs = []
  return { ...f, state, logs, flow: createWebIdle({ state, api: f.api, editable, log: (...a) => logs.push(a.join(' ')) }) }
}

test('#5713 選項：前端、後台、Rust 三份名單一模一樣，預設四小時在名單內', () => {
  const ts = read('../../../supabase/functions/_shared/web_idle.ts')
  const tsList = JSON.parse(/WEB_IDLE_OPTIONS: readonly number\[\] = (\[[^\]]*\])/.exec(ts)[1])
  const rs = read('../../src-tauri/src/accounts/web_idle.rs')
  const rsList = /WEB_IDLE_OPTIONS: \[u32; \d+\] = \[([^\]]*)\]/.exec(rs)[1].split(',').map(x => Number(x.trim()))
  assert.deepEqual([...WEB_IDLE_OPTIONS], tsList)
  assert.deepEqual(rsList, tsList)
  assert.equal(Number(/WEB_IDLE_DEFAULT = (\d+)/.exec(ts)[1]), 240)
  assert.deepEqual(webIdleChoices().map(c => c.label), ['1 小時', '4 小時', '12 小時', '1 天', '3 天', '7 天'])
  assert.deepEqual(Object.keys(WEB_IDLE_TEXT.options).map(Number), [...WEB_IDLE_OPTIONS])
})

test('#5713 讀取：讀到名單內的值就顯示；讀不到、不在名單內、後台沒帶回都講清楚讀不到，不假裝是 4 小時', async () => {
  const ok = flowOf({ value: 1440 })
  await ok.flow.load()
  assert.deepEqual([ok.state.value, ok.state.error, ok.state.loaded], [1440, '', true])
  for (const value of [null, undefined, 30, '240', 0]) {
    const t = flowOf({ value })
    await t.flow.load()
    assert.deepEqual([t.state.value, t.state.error, t.state.loaded], [null, WEB_IDLE_TEXT.readFailed, true], String(value))
  }
  const bad = flowOf({ failGet: new Error('尚未登入，請先登入') })
  await bad.flow.load()
  assert.deepEqual([bad.state.value, bad.state.error], [null, '尚未登入，請先登入'])
  assert.match(bad.logs.join('\n'), /讀不到網頁自動鎖住的時間.*尚未登入/)
  const raw = flowOf({ failGet: new Error('account_settings HTTP 500 boom') })
  await raw.flow.load()
  assert.equal(raw.state.error, WEB_IDLE_TEXT.readFailed)
})

test('#5713 選擇：存成功就換成新值；存失敗白話提示、原文進 log、畫面值不變；存回來的值對不上算沒存成', async () => {
  const t = flowOf({ value: 240 })
  await t.flow.load()
  assert.equal(await t.flow.choose('4320'), true)
  assert.deepEqual([t.state.value, t.calls.at(-1)], [4320, ['set', 4320]])
  const f = flowOf({ value: 240, failSet: new Error('web_idle HTTP 400 bad_request') })
  await f.flow.load()
  assert.equal(await f.flow.choose(60), false)
  assert.deepEqual([f.state.value, f.state.error], [240, WEB_IDLE_TEXT.saveFailed])
  assert.match(f.logs.join('\n'), /沒存成.*bad_request/)
  const e = flowOf({ value: 240, echo: 240 })
  await e.flow.load()
  assert.equal(await e.flow.choose(60), false)
  assert.equal(e.state.value, 240)
  assert.equal(e.state.error, WEB_IDLE_TEXT.saveFailed)
})

test('#5713 選擇守門：不在名單的值、處理中、還沒讀到值，都不送出', async () => {
  const t = flowOf({ value: 240 })
  await t.flow.load()
  for (const bad of [30, '5', 'abc', null, undefined, 61]) assert.equal(await t.flow.choose(bad), false, String(bad))
  t.state.busy = true
  assert.equal(await t.flow.choose(60), false)
  t.state.busy = false
  const none = flowOf({ value: null })
  await none.flow.load()
  assert.equal(await none.flow.choose(60), false)
  assert.deepEqual(t.calls.filter(c => c[0] === 'set'), [])
  assert.deepEqual(none.calls.filter(c => c[0] === 'set'), [])
})

test('#5713 網頁版只能看：不送修改；不畫選單，右邊只寫目前的時間，說明前面寫請在手機或電腦改', async () => {
  const t = flowOf({ value: 240 }, false)
  await t.flow.load()
  assert.equal(await t.flow.choose(60), false)
  assert.deepEqual(t.calls, [['get']])
  const f = fakeApi({ value: 720 })
  const m = mountComponent(AsnWebIdle, { api: f.api, editable: false })
  try {
    await settle(m)
    assertNoEl(m, 'select')
    assert.equal(m.find('.wi-value').textContent.trim(), WEB_IDLE_TEXT.options[720])
    assert.equal(m.find('.wi-web').textContent.trim(), WEB_IDLE_TEXT.webOnly)
    assert.equal(m.find('.wi-note').textContent.trim(), WEB_IDLE_TEXT.webOnly + WEB_IDLE_TEXT.note)
    assert.deepEqual(f.calls, [['get']])
  } finally { m.unmount() }
})

test('#5713 手機與電腦畫面：顯示目前值與最長 14 天的說明；選了就存；重開畫面還是那個值；存失敗講白話', async () => {
  const f = fakeApi({ value: 240 })
  const m = mountComponent(AsnWebIdle, { api: f.api, editable: true })
  try {
    await settle(m)
    assert.equal(picked(m), '240')
    assert.equal(m.find('select').disabled, false)
    assert.equal(m.find('.wi-note').textContent.trim(), WEB_IDLE_TEXT.note)
    assert.ok(WEB_IDLE_TEXT.note.includes('14 天'))
    assertNoEl(m, '.wi-web')
    m.find('select').value = '10080'
    await m.trigger(m.find('select'), 'change')
    await settle(m)
    assert.deepEqual(f.calls, [['get'], ['set', 10080]])
  } finally { m.unmount() }
  const again = mountComponent(AsnWebIdle, { api: f.api, editable: true })
  try {
    await settle(again)
    assert.equal(picked(again), '10080')
  } finally { again.unmount() }
  const bad = fakeApi({ value: 240, failSet: new Error('') })
  const m2 = mountComponent(AsnWebIdle, { api: bad.api, editable: true })
  try {
    await settle(m2)
    m2.find('select').value = '60'
    await m2.trigger(m2.find('select'), 'change')
    await settle(m2)
    assert.equal(m2.find('p.asn-status.k-fail').textContent.trim(), WEB_IDLE_TEXT.saveFailed)
  } finally { m2.unmount() }
})

test('#5713 讀不到時不放選項：只有說明與失敗提示', async () => {
  const f = fakeApi({ value: null })
  const m = mountComponent(AsnWebIdle, { api: f.api, editable: true })
  try {
    await settle(m)
    assertNoEl(m, 'select')
    assert.equal(m.find('p.asn-status.k-fail').textContent.trim(), WEB_IDLE_TEXT.readFailed)
  } finally { m.unmount() }
})

function webRig(reply) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url)
    calls.push({ action: u.searchParams.get('action'), method: init.method ?? 'GET', body: init.body })
    const body = JSON.stringify(reply)
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => reply, text: async () => body }
  }
  const store = new Map()
  const session = createWebSession({ storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)) }, removeItem: k => { store.delete(k) } } })
  session.setToken('header.payload.secret-signature')
  const backend = createBackend({ base: 'https://relay.example/fn', session, fetchFn, log: () => {} })
  const h = createWebHost({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, backend, base: 'https://relay.example/fn', fetchFn })
  return { calls, host: h }
}

test('#5713 網頁版：讀取走後台帳號設定、不帶任何修改欄位；修改指令回不支援、不打後台', async () => {
  const r = webRig({ ai_wake_limit: 20, web_idle_minutes: 720 })
  assert.equal(await r.host.invoke('auth_web_idle_get'), 720)
  assert.deepEqual(r.calls.map(c => [c.action, c.method, c.body]), [['account_settings', 'POST', '{}']])
  await assert.rejects(() => r.host.invoke('auth_web_idle_set', { minutes: 60 }), /還沒有這個功能/)
  assert.equal(r.calls.length, 1)
  const none = webRig({ ai_wake_limit: 20 })
  assert.equal(await none.host.invoke('auth_web_idle_get'), null)
  const f = createWebIdle({ state: newWebIdleState(), api: { getWebIdle: () => none.host.invoke('auth_web_idle_get'), setWebIdle: () => assert.fail('網頁不該送修改') }, editable: false })
  await f.load()
})

test('#5713 設備頁：有後端可以呼叫的畫面在網頁登入清單上面放自動登出時間；沒有後端的不放也不打', async () => {
  const sent = []
  const fake = { core: { invoke: async (cmd, args) => { sent.push([cmd, args]); return cmd === 'auth_web_idle_get' ? 240 : cmd === 'relay_device_web_sessions' ? { sessions: [] } : {} } } }
  const before = realHost
  try {
    setHost(makeHost(null))
    const none = mountComponent(SettingsPanel, { st: { devices: [] }, meAv: '', catKey: 'devices' })
    try {
      await settle(none)
      assertNoEl(none, '.wi-box')
    } finally { none.unmount() }
    assert.deepEqual(sent, [])
    setHost(makeHost(fake))
    const m = mountComponent(SettingsPanel, { st: { devices: [] }, meAv: '', catKey: 'devices' })
    try {
      await settle(m)
      assert.equal(picked({ find: s => m.find(`.wi-box ${s}`) }), '240')
      assert.equal(m.container.querySelectorAll('.wi-box').length, 1)
      const kids = [...m.find('.ws-box').children].map(e => e.className.split(' ')[0])
      assert.deepEqual(kids.slice(0, 2), ['dv-sechead', 'wi-box'], '自動登出收在網頁登入區裡，排在標題那一行下面、瀏覽器列表上面')
    } finally { m.unmount() }
  } finally { setHost(before) }
})
