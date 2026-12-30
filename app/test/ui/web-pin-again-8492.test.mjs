import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WEB_PIN_SET_TEXT as T, createWebPinSet, newWebPinState } from '../../ui/lib/device/web-pin-set.mjs'
import { makeWebSessionsApi } from '../../ui/lib/core/tauri.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DOWN = new Error('連線失敗：連不上 ASN，請檢查網路')

function page(needOld, answers) {
  const calls = [], logs = [], state = newWebPinState()
  const api = makeWebSessionsApi(async (cmd, args) => { calls.push(args); const a = answers.shift() ?? { ok: true }; if (a instanceof Error) throw a; return a })
  const flow = createWebPinSet({ state, needOld, log: (...a) => logs.push(a.join(' ')), api })
  const fill = () => { flow.start(); flow.type('old', '111112'); flow.type('fresh', '482913'); flow.type('again', '482913') }
  fill()
  return { state, flow, calls, logs, fill }
}

test('#8492 網頁改 PIN：沒收到回應就沿用同一個編號，取消後重打也一樣；收到回答就換新的', async () => {
  const p = page(true, [DOWN, DOWN, { ok: true }, { text: 'PIN 不對，還可以試 4 次' }])
  await p.flow.save(); await p.flow.save()
  p.flow.cancel(); p.fill()
  assert.equal(await p.flow.save(), true)
  assert.equal(p.state.note, T.doneWeb)
  p.fill(); await p.flow.save(); p.fill(); await p.flow.save()
  const [a, b, c, d, e] = p.calls.map(x => x.client_id)
  assert.match(a, UUID)
  assert.deepEqual([b, c], [a, a])
  assert.equal(new Set([a, d, e]).size, 3)
  assert.ok(!JSON.stringify(p.state).includes(e))
  assert.equal(p.logs.length, 2)
  for (const secret of ['482913', '111112', a]) assert.ok(!p.logs.join('\n').includes(secret))
})

test('#8492 電腦與手機直接設新的 PIN：照舊只送新的', async () => {
  const p = page(false, [DOWN])
  await p.flow.save(); await p.flow.save()
  assert.deepEqual(p.calls, [{ pin: '482913' }, { pin: '482913' }])
})

test('#8492 網頁送到後台的內容：有編號才帶', async () => {
  const sent = [], host = createWebHost({ backend: { call: async (a, o) => { sent.push(o.body); return { ok: true } } } })
  for (const extra of [{}, { client_id: 'k' }]) await host.invoke('relay_device_web_pin_set', { pin: '482913', old: '111112', ...extra })
  assert.deepEqual(sent, [{ pin: '482913', old: '111112' }, { pin: '482913', old: '111112', client_id: 'k' }])
})
