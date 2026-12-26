import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const NIGHT = new Date(2026, 11, 24, 23, 30).getTime()
const HOUR = 3600_000
const friend = { id: 'P/demo', nick: 'demo', engine: 'claude', agent: 'demo', node: 'P', device: '本機', status: 'online' }
const log = () => [{ id: 'a', kind: 'them', who: 'demo', face: 'd', text: '今晚先到這裡', t: NIGHT - 60_000, time: '23:29' }]
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const pills = m => m.findAll('.l-day').map(e => e.textContent.trim())
async function opened(t, more = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: NIGHT })
  const m = mountComponent(ChatPane, V => V.reactive({ friend, log: log(), noBar: true, ...more }))
  await settle(m)
  assert.deepEqual(pills(m), ['今日'])
  return m
}

test('#7561：電腦睡過午夜再醒來：昨天的訊息一分鐘內改寫成「昨日」', async t => {
  const m = await opened(t)
  try {
    t.mock.timers.setTime(NIGHT + 8 * HOUR)
    t.mock.timers.tick(60_000)
    await settle(m)
    assert.deepEqual(pills(m), ['昨日'])
  } finally { m.unmount() }
})

test('開著不關跨過午夜：一樣會換；連過兩個午夜寫日期', async t => {
  const m = await opened(t)
  try {
    t.mock.timers.tick(31 * 60_000)
    await settle(m)
    assert.deepEqual(pills(m), ['昨日'])
    t.mock.timers.setTime(NIGHT + 30 * HOUR)
    t.mock.timers.tick(60_000)
    await settle(m)
    assert.deepEqual(pills(m), ['12/24'])
  } finally { m.unmount() }
})

test('切回畫面那一刻就換，不用等；關掉對話後不再計時', async t => {
  let wake = null
  const m = await opened(t, { screen: { visible: () => true, onVisibility: f => { wake = f; return () => { wake = null } } } })
  t.mock.timers.setTime(NIGHT + 8 * HOUR)
  wake()
  await settle(m)
  assert.deepEqual(pills(m), ['昨日'])
  m.unmount()
  assert.equal(wake, null)
})
