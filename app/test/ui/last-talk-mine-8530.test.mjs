import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { chatListRows } from '../../ui/lib/roster/recent.mjs'
import { pinnedRecentOrder, sortFriends } from '../../ui/lib/chat/search.mjs'
import { memStore } from '../helpers.mjs'

const pid = c => `p_${c.repeat(20)}`, fid = c => `W/${pid(c)}`
const NOW = Date.UTC(2026, 11, 28, 4), HOUR = 3_600_000
const at = t => new Date(t).toISOString()
const mail = (n, c, t) => ({ id: `0000000${n}-1111-4111-8111-111111111111`, from_node: 'W', from_agent: c, from_partner_id: pid(c), to_agent: 'ME', body: `第 ${n} 則`, created_at: at(t) })
const sentRow = (n, t) => ({ id: `0000000${n}-2222-4222-8222-222222222222`, dir: 'me', from_node: 'T', body: '我在別台說的', created_at: at(t) })

function rig(t) {
  const st = { now: NOW, box: [mail(1, 'a', NOW - 24 * HOUR), mail(2, 'b', NOW - HOUR)], rows: {}, fail: false }
  const store = memStore()
  const open = async () => {
    const core = new AsnCore({
      transport: {
        list: async () => ({ members: [{ id: 'T', agents: [] }, { id: 'W', agents: ['a', 'b'].map(c => ({ name: c, status: 'idle', cwd_label: 'x', partner_id: pid(c) })) }] }),
        inbox: async () => ({ messages: st.box.splice(0) }), ack: async () => {},
        send: async () => { if (st.fail) throw new Error('連線失敗'); return { id: '99999999-1111-4111-8111-111111111111' } },
        sendAttachment: async () => { if (st.fail) throw new Error('連線失敗'); return { id: '88888888-1111-4111-8111-111111111111', attachment_id: '77777777-1111-4111-8111-111111111111', name: 'a.txt', bytes: 3 } },
        history: async (_node, _agent, partner) => ({ messages: st.rows[partner] ?? [] }),
      },
      store, selfNode: 'T', windowName: 'ME', now: () => st.now, pollMs: 1e8, rosterMs: 1e8, localMs: 0, statusPollMs: 1e8,
    })
    t.after(() => core.stop())
    await core.start()
    return core
  }
  return { st, store, open }
}
const both = core => {
  const friends = core.snapshot().friends
  const page = sortFriends(friends, pinnedRecentOrder(null)).map(f => [f.agent, f.lastAt])
  const chats = chatListRows({ friends, logOf: id => core.viewOf(id), now: NOW + HOUR }).map(x => [x.friend.agent, x.at])
  assert.deepEqual(page, chats, '夥伴頁和對話頁的先後、時間都一樣')
  return page
}

test('#8530 剛寄信給他：夥伴頁馬上排第一、時間是剛剛；沒寄成的不算', async t => {
  const { st, open } = rig(t)
  const core = await open()
  assert.deepEqual(both(core), [['b', NOW - HOUR], ['a', NOW - 24 * HOUR]])
  st.fail = true
  await core.send(fid('a'), '在嗎')
  await core.sendAttachment(fid('a'), { kind: 'file', name: 'a.txt', data: 'x' })
  assert.equal(both(core)[0][0], 'b')
  st.fail = false
  await core.send(fid('a'), '在嗎')
  assert.deepEqual(both(core), [['a', NOW], ['b', NOW - HOUR]])
})

test('#8530 傳檔案給他也算', async t => {
  const { open } = rig(t)
  const core = await open()
  await core.sendAttachment(fid('a'), { kind: 'file', name: 'a.txt', data: 'x' })
  assert.deepEqual(both(core)[0], ['a', NOW])
})

test('#8530 在別台寄的，補歷史時也算進去；補歷史途中名單剛好更新過也一樣', async t => {
  const { st, open } = rig(t)
  const core = await open()
  st.rows[pid('a')] = [sentRow(3, NOW - 60_000)]
  const going = core.syncHistory(fid('a'), { force: true })
  await core.refreshRoster()
  await going
  assert.deepEqual(both(core), [['a', NOW - 60_000], ['b', NOW - HOUR]])
})

test('#8530 寄出之後才收到他早一點寫的舊信：時間不會倒退', async t => {
  const { st, open } = rig(t)
  const core = await open()
  await core.send(fid('a'), '在嗎')
  st.box.push(mail(4, 'a', NOW - 2 * HOUR))
  await core.pull('bell')
  assert.deepEqual(both(core)[0], ['a', NOW])
})

test('#8530 這台的時鐘快了十分鐘：補歷史換成後台的時間後，兩頁一起改', async t => {
  const { st, open } = rig(t)
  const core = await open()
  st.now = NOW + 600_000
  await core.send(fid('a'), '在嗎')
  st.rows[pid('a')] = [{ ...sentRow(5, NOW), id: '99999999-1111-4111-8111-111111111111', body: '在嗎' }]
  await core.syncHistory(fid('a'), { force: true })
  assert.deepEqual(both(core)[0], ['a', NOW])
})

test('#8530 更新前就寄過的：重開後照對話記錄算', async t => {
  const { store, open } = rig(t)
  let core = await open()
  await core.send(fid('a'), '在嗎')
  await core.stop()
  store.data.friends.find(f => f.id === fid('a')).lastAt = NOW - 24 * HOUR
  core = await open()
  assert.deepEqual(both(core)[0], ['a', NOW])
})

test('#8530 對話記錄裡只剩系統小字：留著原本的時間，不會變成沒有', async t => {
  const { store, open } = rig(t)
  let core = await open()
  await core.stop()
  store.data.logs[fid('b')] = [{ k: 'sys', text: '已換班', t: NOW }]
  core = await open()
  assert.equal(core.friends.get(fid('b')).lastAt, NOW - HOUR)
})
