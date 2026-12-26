import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { soonerAfterFails } from '../../ui/lib/core/paced-query.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const ME = 'me'
const mail = { id: '11111111-1111-4111-8111-111111111111', from_node: 'W', from_agent: 'p01', from_partner_id: 'p_00000000000000000001', to_agent: ME, body: '剛好那次失敗', created_at: new Date(1_000_000).toISOString() }

async function boot(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 })
  const st = { down: false, box: [], at: [] }
  const core = new AsnCore({
    transport: {
      list: async () => ({ members: [] }), readSync: async () => ({ marks: {} }), send: async () => ({}),
      inbox: async () => { st.at.push((Date.now() - 1_000_000) / 1000); if (st.down) throw new Error('inbox HTTP 503'); return { messages: st.box } },
      ack: async ids => { if (st.ackDown) throw new Error('ack HTTP 503'); st.box = st.box.filter(m => !ids.includes(m.id)) },
    },
    store: { load: async () => null, save: async () => {} }, selfNode: 'T', windowName: ME,
  })
  await core.start()
  await settle()
  t.after(() => core.stop())
  st.at.length = 0
  const pass = async s => { for (let i = 0; i < s; i++) { t.mock.timers.tick(1000); await settle() } }
  return { core, st, pass, texts: () => [...core.logs.values()].flat().map(m => m.text) }
}

test('門鈴叫了去收信、剛好那次失敗：十幾秒內自己再收，不用等兩分鐘', async t => {
  const h = await boot(t)
  h.st.down = true
  h.st.box = [mail]
  await h.core.pull('bell')
  assert.deepEqual(h.texts(), [])
  h.st.down = false
  await h.pass(20)
  assert.deepEqual(h.texts(), ['剛好那次失敗'])
})

test('後台一直不通：越問越慢，最多回到兩分鐘一次；通了之後照原本的間隔', async t => {
  const h = await boot(t)
  h.st.down = true
  await h.core.pull('bell')
  await h.pass(600)
  const gaps = h.st.at.slice(1).map((s, i) => s - h.st.at[i])
  assert.deepEqual(gaps.slice(0, 3), [10, 20, 40])
  assert.ok(gaps.slice(3).every(g => g >= 80), String(gaps))
  assert.ok(h.st.at.length <= 9, String(h.st.at))
  h.st.down = false
  await h.pass(120)
  h.st.at.length = 0
  await h.pass(3600)
  assert.equal(h.st.at.length, 30)
})

test('收得到但一直確認不了：一樣越問越慢，那則訊息只出現一次；確認得了之後照原本的間隔', async t => {
  const h = await boot(t)
  h.st.ackDown = true
  h.st.box = [mail]
  await h.core.pull('bell')
  await h.pass(3600)
  const gaps = h.st.at.slice(1).map((s, i) => s - h.st.at[i])
  assert.deepEqual(gaps.slice(0, 3), [10, 20, 40])
  assert.ok(gaps.slice(4).every(g => g >= 120), String(gaps))
  assert.deepEqual(h.texts(), ['剛好那次失敗'])
  h.st.ackDown = false
  await h.pass(120)
  assert.deepEqual(h.st.box, [])
  h.st.at.length = 0
  await h.pass(3600)
  assert.equal(h.st.at.length, 30)
})

test('收信一直失敗時，連線送來一封成功的，不會把越問越慢的節奏改回兩分鐘', async t => {
  const h = await boot(t)
  h.st.down = true
  await h.core.pull('bell')
  await h.core.pull('link', [mail])
  await h.pass(10)
  assert.deepEqual(h.texts(), ['剛好那次失敗'])
  assert.equal(h.st.at.length, 2)
})

test('群組：清單或開著的群組讀不到就算失敗，讀到了就不算；自己不在的群組不算', async () => {
  const st = { list: false, read: false }
  const invoke = async cmd => {
    if (cmd === 'relay_rooms') { if (st.list) throw new Error('room_list HTTP 503'); return { rooms: [{ id: 'g1', name: '群', last_seq: 1, members: [], mine: [{ member: '~u:me', unread: 1 }] }] } }
    if (cmd === 'relay_room_read') { if (st.read) throw new Error('room_read HTTP 503'); return { messages: [] } }
    return {}
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: ME })
  const round = async () => { await hub.refresh(); await hub.read('g1', { force: true }); return Boolean(hub.missed(['g1', '走了的群組'])) }
  assert.equal(await round(), false)
  st.read = true
  assert.equal(await round(), true)
  assert.equal(Boolean(hub.missed([])), false, '沒開著的群組不管')
  st.read = false
  assert.equal(await round(), false)
  st.list = true
  assert.equal(await round(), true)
})

test('間隔：沒失敗照原本，失敗後 10、20、40 秒，不會比原本慢', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(n => soonerAfterFails(n, 60_000)), [60_000, 10_000, 20_000, 40_000, 60_000, 60_000])
  const page = jsSource('ui/pages/list/core-roster.mjs')
  assert.match(page, /const ms = roomFails > 0 \? 60_000 : listPace\.ms\(60_000\);.*soonerAfterFails\(roomFails, ms\)/)
  assert.match(page, /roomFails = hub\.missed\(\[\.\.\.openedRooms\]\.map\(roomIdOf\)\) \? roomFails \+ 1 : 0/)
})
