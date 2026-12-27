import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }

for (const skin of ['aero', 'line']) {
  test(`群組裡打 @ 選人時，每打一個字不會讓訊息串重算（${skin}）；選單照樣跟著變、選得到人`, async () => {
    let reads = 0
    const say = i => ({ k: i % 2 ? 'me' : 'them', id: `m${i}`, seq: i, t: 1000 * i, get text() { reads++; return `第 ${i} 則` } })
    const mentionable = ['阿寶一號', '阿寶二號', '黑糖'].map(label => ({ label, kind: 'ai', badge: 'AI' }))
    const m = mountComponent(ChatPane, V => V.reactive({
      friend: { id: 'room:g1', room: true, nick: '專案群', status: 'online', mentionable, marks: { labels: [], aiNames: [] } },
      log: Array.from({ length: 30 }, (_, i) => say(i + 1)), active: true, skin,
    }))
    try {
      await settle(m)
      const box = m.find('.composer textarea')
      const type = async v => { box.value = v; box.setSelectionRange(v.length, v.length); await m.trigger(box, 'input'); await settle(m) }
      const names = () => m.findAll('.mention-menu .mention-name').map(e => e.textContent)
      const on = () => m.find('.mention-menu .on .mention-name').textContent
      assert.ok(reads > 0)
      reads = 0
      await type('@')
      assert.deepEqual(names(), ['阿寶一號', '阿寶二號', '黑糖'])
      await type('@阿')
      await type('@阿寶')
      assert.deepEqual(names(), ['阿寶一號', '阿寶二號'])
      await m.trigger(box, 'keydown', { key: 'ArrowDown' })
      await settle(m)
      assert.equal(on(), '阿寶二號')
      await m.trigger(box, 'keydown', { key: 'Enter' })
      await settle(m)
      assert.equal(box.value.trim(), '@阿寶二號')
      assert.deepEqual(names(), [])
      assert.equal(reads, 0)
    } finally { m.unmount() }
  })
}
