import test from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'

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
      ack: async ids => { st.box = st.box.filter(m => !ids.includes(m.id)) },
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
