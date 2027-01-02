import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WEB_PIN_SET_TEXT as T, createWebPinSet, newWebPinState } from '../../ui/lib/device/web-pin-set.mjs'
import { makeWebSessionsApi } from '../../ui/lib/core/tauri.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'

const rig = (answer, needOld = false) => {
  const state = newWebPinState(), asked = []
  const flow = createWebPinSet({ state, needOld, log: () => {}, api: { setPin: async (...a) => { asked.push(a); if (answer instanceof Error) throw answer; return answer } } })
  const fill = (fresh, again = fresh, old = '') => { flow.start(); flow.type('old', old); flow.type('fresh', fresh); flow.type('again', again) }
  return { state, flow, asked, fill }
}

test('#7891 設備頁設新的 PIN：兩次一樣才送；存好收起來並說網頁要用新的', async () => {
  const r = rig({ ok: true })
  r.fill('48291'); assert.equal(await r.flow.save(), false)
  r.fill('482913', '482914'); assert.equal(await r.flow.save(), false); assert.match(r.state.error, /不一樣/); assert.equal(r.state.fresh, '')
  r.fill('482 913'); assert.equal(await r.flow.save(), true)
  assert.deepEqual(r.asked, [['482913', null]]); assert.deepEqual(r.state, { ...newWebPinState(), note: T.done })
})

test('#7891 網頁上改要先給現在的 PIN；錯了說還剩幾次、要等多久，不說存好', async () => {
  const r = rig({ text: 'PIN 不對，還可以試 4 次' }, true)
  r.fill('482913'); assert.equal(r.flow.ready(), false)
  r.fill('482913', '482913', '111112'); assert.equal(await r.flow.save(), false)
  assert.deepEqual(r.asked.map(a => a.slice(0, 2)), [['482913', '111112']]); assert.equal(r.state.error, 'PIN 不對，還可以試 4 次'); assert.equal(r.state.old, ''); assert.equal(r.state.open, true)
  const w = rig({ kind: 'wait', seconds: 900 }, true); w.fill('482913', '482913', '111112'); await w.flow.save(); assert.match(w.state.error, /15 分鐘/)
  const odd = rig({ kind: 'create' }, true); odd.fill('482913', '482913', '111112'); await odd.flow.save(); assert.equal(odd.state.error, T.failed)
  const ok = rig({ ok: true }, true); ok.fill('482913', '482913', '111112'); await ok.flow.save(); assert.equal(ok.state.note, T.doneWeb)
})

test('#7891 後台的白話照講；看不懂的錯誤換成「沒有存成」，打的字留著可以再按', async () => {
  const r = rig(new Error('這組太好猜，換一組，不要六個一樣或照順序')); r.fill('111111'); await r.flow.save()
  assert.match(r.state.error, /太好猜/); assert.equal(r.state.busy, false)
  const x = rig(new Error('HTTP 500 internal')); x.fill('482913'); await x.flow.save(); assert.equal(x.state.error, T.failed); assert.equal(x.state.fresh, '482913')
})

test('#7891 同一個入口：電腦與手機只送新的；網頁送到後台的動作帶現在的 PIN，錯誤換成白話', async () => {
  const calls = [], api = makeWebSessionsApi(async (cmd, args) => { calls.push([cmd, args]) })
  await api.setPin('482913'); await api.setPin('482913', '111112')
  assert.deepEqual(calls, [['relay_device_web_pin_set', { pin: '482913' }], ['relay_device_web_pin_set', { pin: '482913', old: '111112' }]])
  const sent = [], host = createWebHost({ backend: { call: async (a, o) => { sent.push([a, o.body]); throw Object.assign(new Error('x'), { backendCode: 'pin_wrong', data: { left: 2 } }) } } })
  assert.deepEqual(await host.invoke('relay_device_web_pin_set', { pin: '482913', old: '111112' }), { text: 'PIN 不對，還可以試 2 次' })
  assert.deepEqual(sent, [['web_pin_set', { pin: '482913', old: '111112' }]])
})
