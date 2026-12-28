import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMessageFind, hitChat, newFindState } from '../../ui/lib/chat/message-find.mjs'

function rig({ on = true } = {}) {
  const st = { ...newFindState(), on }, calls = [], timers = []
  const api = { search: q => new Promise((ok, no) => calls.push({ q, ok, no })) }
  const find = createMessageFind({ api, st, later: fn => timers.push(fn) - 1, drop: i => { timers[i] = null } })
  const fire = () => { for (const fn of timers.splice(0)) fn?.() }
  const settle = async () => { for (let i = 0; i < 6; i++) await null }
  return { st, calls, find, fire, settle }
}
const ok = (...hits) => ({ ok: true, hits, more: false, unread: 0 })

test('#1481 打得很快只搜最後那一次', async () => {
  const { st, calls, find, fire, settle } = rig()
  for (const q of ['開', '開會', '開會 ', '開會前']) find.type(q)
  assert.deepEqual([calls.length, st.phase], [0, 'busy'])
  fire()
  await settle()
  assert.deepEqual(calls.map(c => c.q), ['開會前'])
})

test('#1481 舊結果晚到、舊失敗晚到都不蓋新的', async () => {
  const { st, calls, find, fire, settle } = rig()
  for (const q of ['一', '二', '三']) { find.type(q); fire() }
  calls[2].ok(ok('新的'))
  await settle()
  calls[0].ok(ok('舊的'))
  calls[1].no(new Error('斷了'))
  await settle()
  assert.deepEqual([st.phase, st.hits], ['done', ['新的']])
})

test('#1481 搜到一半清掉或改字，回來的結果不畫出來', async () => {
  const { st, calls, find, fire, settle } = rig()
  find.type('開會'); fire(); find.type('')
  calls[0].ok(ok('開會'))
  await settle()
  assert.deepEqual([st.phase, st.hits], ['', []])
  find.type('報價'); fire(); find.type('報價單')
  calls[1].no(new Error('斷了'))
  await settle()
  assert.deepEqual([st.phase, st.hits], ['busy', []])
})

test('#1481 沒成功就說，重試再找一次', async () => {
  const { st, calls, find, fire, settle } = rig()
  find.type('開會'); fire()
  calls[0].ok({ error: 'io' })
  await settle()
  assert.equal(st.phase, 'fail')
  void find.retry()
  assert.equal(st.phase, 'busy')
  calls[1].ok(ok('有了'))
  await settle()
  assert.deepEqual([st.phase, st.hits], ['done', ['有了']])
})

test('#1481 只有空白不搜', () => {
  const { st, calls, find, fire } = rig()
  find.type(' \u3000 '); fire()
  assert.deepEqual([calls.length, st.phase], [0, ''])
})

test('#1481 這台沒有帳本：打字不去找', () => {
  const { st, calls, find, fire } = rig({ on: false })
  find.type('開會'); fire()
  assert.deepEqual([calls.length, st.phase], [0, ''])
})

test('#1481 沒有這個功能的平台：什麼都不做', async () => {
  const st = newFindState()
  const find = createMessageFind({ api: null, st })
  await find.look()
  find.type('開會')
  assert.deepEqual([st.on, st.phase], [false, ''])
})

test('#1481 結果對到哪一段對話：群組看編號，一對一看對方是哪位夥伴，不看名字', () => {
  const rooms = [{ id: 'g1', chatId: 'room:g1', name: '甲組' }, { id: 'g2', chatId: 'room:g2', name: '甲組' }]
  const friends = [{ id: 'W/p_1', node: 'W', agent: '佩佩', nick: '佩佩', partnerId: 'p_1' }, { id: 'M/p_2', node: 'M', agent: '佩佩', nick: '佩佩', partnerId: 'p_2' }]
  const at = hit => hitChat(hit, { friends, rooms })?.id ?? null
  assert.equal(at({ kind: 'group', room: 'g2' }), 'room:g2')
  assert.equal(at({ kind: 'group', room: 'g3' }), null)
  assert.equal(at({ kind: 'pair', room: 'dm-1', peer: { id: 'p:p_2' } }), 'M/p_2')
  assert.equal(at({ kind: 'pair', room: 'dm-1', peer: { id: 'n:W/佩佩' } }), null)
  assert.equal(at({ kind: 'pair', room: 'dm-1', peer: { id: 'p:p_9' } }), null)
  assert.equal(at({ kind: 'pair', room: 'dm-1', peer: null }), null)
})
