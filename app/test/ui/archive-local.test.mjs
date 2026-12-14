// 後台查不到那位夥伴（封存回 404 not_found）：直接從本機名單拿掉，往來記錄不刪，不當失敗講（#2852，擁有者 12-07）。
// 以前是「只在本機標成已封存」：那個標記只有做動作的那台有，電腦和手機的「已封存（N）」因此對不起來。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { activeFriends, archivedFriends, runArchive } from '../../ui/lib/partner/archive.mjs'
import { memStore } from '../helpers.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const OLD = fid('H', 'claude-07')   // 本機存檔裡的舊好友，後台名單已經沒有
const members = (extra = []) => () => ({ members: [withCodes({ id: 'H', name: '家用機', agents: [{ name: '別位', status: 'idle' }, ...extra], offline_agents: [], archived_keys: [] })] })
const cores = []
after(() => Promise.all(cores.map(c => c.stop())))   // 某一支紅在半路也要收掉計時器，不然整個行程不會結束
const mk = (store, list = members(), inbox = async () => ({ messages: [] })) => {
  const c = new AsnCore({ transport: { list: async () => list(), inbox, ack: async () => {} }, store, selfNode: 'ME', windowName: 'ME-ASN', rosterMs: 1e9, pollMs: 1e9, statusPollMs: 1e9 })
  cores.push(c)
  return c
}
const seed = (o = {}) => memStore({
  friends: [{ id: OLD, node: 'H', agent: 'claude-07', nick: 'claude-07', partnerId: PID('H', 'claude-07'), known: true, ...o }],
  logs: { [OLD]: [{ k: 'them', text: '嗨', t: 5, id: 'a' }] },
})
const notFound = { partnerArchive: async () => { throw new Error('partner_archive HTTP 404 not_found') } }
const names = fs => fs.map(f => f.agent).sort()
const old = c => c.snapshot().friends.find(x => x.id === OLD)
const forgetOn = c => f => c.forgetFriend(f)

for (const [what, archived] of [['封存', true], ['取消封存', false]]) {
  test(`#2852 ${what}時後台查不到：從本機名單拿掉（一般與已封存都沒有），不說失敗，往來記錄不刪`, async () => {
    const store = seed(), c = mk(store)
    await c.start()
    const r = await runArchive(notFound, old(c), archived, forgetOn(c))
    assert.deepEqual([r.ok, r.text], [true, '已從名單移除，往來記錄保留。'])
    await c.refreshRoster()
    assert.deepEqual(names(activeFriends(c.snapshot().friends)), ['別位'])
    assert.deepEqual(archivedFriends(c.snapshot().friends), [])
    assert.equal(c.logOf(OLD).length, 1, '記憶體裡的往來記錄還在')
    await c.stop()
    const saved = await store.load()
    assert.ok(!saved.friends.some(f => f.id === OLD), '好友存檔不再有這一列')
    assert.equal(saved.logs[OLD]?.length, 1, '存檔裡的往來記錄還在')
  })
}

test('#2852 拿掉之後重開不會回來，往來記錄一直留著；名單又列出它時接回原本的記錄', async () => {
  const store = seed(), c = mk(store)
  await c.start()
  await runArchive(notFound, old(c), true, forgetOn(c))
  await c.stop()
  const c2 = mk(store)
  await c2.start()
  assert.equal(old(c2), undefined)
  await c2.stop()
  assert.equal((await store.load()).logs[OLD]?.length, 1, '重開後再存一次也不丟')
  const c3 = mk(store, members([{ name: 'claude-07', status: 'idle' }]))
  await c3.start()
  assert.deepEqual(names(activeFriends(c3.snapshot().friends)), ['claude-07', '別位'])
  assert.equal(c3.logOf(OLD).length, 1)
  await c3.stop()
})

test('#2852 舊版只在本機標已封存的那些（存檔帶 localArchived）：不進名單，往來記錄留著', async () => {
  const store = seed({ localArchived: true }), c = mk(store)
  await c.start()
  assert.deepEqual(names(c.snapshot().friends), ['別位'])
  await c.stop()
  const saved = await store.load()
  assert.ok(!saved.friends.some(f => f.id === OLD || 'localArchived' in f), '標記不再寫回')
  assert.equal(saved.logs[OLD]?.length, 1)
})

test('#2852 拿掉的那位又寄信來：回到名單，舊記錄接著新信', async () => {
  let mails = []
  const c = mk(seed(), members(), async () => ({ messages: mails }))
  await c.start()
  await runArchive(notFound, old(c), true, forgetOn(c))
  mails = [{ id: '11111111-1111-4111-8111-111111111111', from_node: 'H', from_agent: 'claude-07', from_partner_id: PID('H', 'claude-07'), to_node: 'ME', to_agent: 'ME-ASN', body: '我回來了', created_at: new Date().toISOString() }]
  await c.pull('test')
  assert.ok(names(activeFriends(c.snapshot().friends)).includes('claude-07'))
  assert.deepEqual(c.logOf(OLD).filter(x => x.k === 'them').map(x => x.id), ['a', mails[0].id])
  await c.stop()
})

test('#2852 其他失敗照實說（登入、網路、沒帶原因的 404）：不從名單拿掉', async () => {
  const c = mk(seed())
  await c.start()
  const bad = msg => runArchive({ partnerArchive: async () => { throw new Error(msg) } }, old(c), true, forgetOn(c))
  assert.match((await bad('尚未登入，無法封存夥伴')).text, /登入/)
  assert.match((await bad('partner_archive 連線失敗：timeout')).text, /網路/)
  assert.equal((await bad('partner_archive HTTP 404')).ok, false)
  assert.ok(old(c))
  await c.stop()
})

test('#2852 三個做得到封存的畫面（電腦名單、獨立對話視窗、手機）都接了「從名單拿掉」', () => {
  assert.match(jsSource('ui/pages/list/buddy-menu.mjs'), /setForgetter\(f => core\.forgetFriend\(f\)\)/)
  assert.match(jsSource('ui/pages/m/boot.mjs'), /setForgetter\(f => core\.forgetFriend\(f\)\)/)
  assert.match(jsSource('ui/pages/chat/chat.js'), /setForgetter\([^\n]*op: 'forget'/)
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /c\.op === 'forget'[^\n]*core\.forgetFriend/)
})
