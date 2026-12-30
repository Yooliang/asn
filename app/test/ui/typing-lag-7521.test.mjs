import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }

for (const skin of ['aero', 'line']) {
  test(`#7521 打字不會讓訊息串重算（${skin}）；傳送鈕照樣跟著亮滅、送出照常`, async () => {
    let reads = 0
    const say = (k, i) => ({ k, id: `m${i}`, t: 1000 * i, get text() { reads++; return `第 ${i} 則` } })
    let P = null
    const m = mountComponent(ChatPane, V => (P = V.reactive({
      friend: { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '甲', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) },
      log: Array.from({ length: 30 }, (_, i) => say(i % 2 ? 'me' : 'them', i + 1)), active: true, skin,
    })))
    try {
      await settle(m)
      const box = () => m.find('textarea'), send = () => m.find('.composer-send')
      const type = async v => { await m.trigger(box(), 'input', { value: v }); await settle(m) }
      assert.ok(reads > 0)
      assert.equal(send().disabled, true)
      reads = 0
      await type('你')
      assert.equal(send().disabled, false)
      await type('你好')
      await type('你好嗎')
      assert.equal(reads, 0)
      assert.equal(box().value, '你好嗎')
      P.log = [...P.log, say('them', 31)]
      await settle(m)
      assert.ok(reads > 0)
      assert.equal(box().value, '你好嗎')
      await m.trigger(box().closest('form'), 'submit')
      await settle(m)
      assert.deepEqual(m.emitted('send'), [['你好嗎']])
      assert.equal(box().value, '')
      assert.equal(send().disabled, true)
    } finally { m.unmount() }
  })
}
