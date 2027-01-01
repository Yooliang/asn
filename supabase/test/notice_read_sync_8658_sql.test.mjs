import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { compatWorlds } from './_dm_world.mjs'
import { all, one, PC, PHN, U1, W1, WEB } from './_dm_fixture.mjs'
import { createNoticeReads, NOTICE_SLOTS, unreadNotices } from '../../app/ui/lib/notice/notice-read.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()

function device(w, node, seat) {
  const log = [], f = { unread: 0 }, marks = {}
  let dirty = {}
  const reads = createNoticeReads({ marks: () => marks, dirty: () => dirty, queue: () => {}, moved: () => {} })
  const sync = async () => {
    const sent = Object.entries(dirty).map(([key, at]) => ({ key, at }))
    dirty = {}
    Object.assign(marks, (await w.ok(w.e.call(node, U1, 'read_sync', { marks: sent }))).marks)
    reads.settle(f, log)
  }
  return {
    sync,
    pull: async () => {
      const got = await seat.recv()
      if (!got.length) return
      for (const m of got) { log.push({ k: 'them', id: m.fanout_id ?? m.id, t: Date.parse(m.created_at), text: m.body }); f.unread++ }
      await seat.ack(got.map(m => m.id))
    },
    read: () => { reads.read(f, log); return sync() },
    unread: () => unreadNotices(log, f.unread).map(m => m.text).reverse(),
  }
}

for (const on of [false, true]) {
  test(`#8658 真的後台與收信入口：手機看過的通知，電腦跟著消；電腦離線那時的、網頁收不到的，不會被一起標掉（兩人對話${on ? '開' : '關'}）`, { skip }, async () => {
    const w = await world({ on })
    const say = async (topic, text) => { const r = await w.rpc('asn_relay_send_notice', { p_node: W1, p_topic: topic, p_body: text, p_limit: 100 }); assert.equal(r.notify, 'sent', JSON.stringify(r)); await w.db.exec('select pg_sleep(0.002)') }
    const phone = device(w, PHN, w.phone), pc = device(w, PC, w.pc), web = device(w, WEB, w.web)
    const pull = async () => { for (const c of [phone, pc, web]) await c.pull() }
    if (!on) await w.db.query(`update relay.asn_presence set updated_at = now() - interval '1 hour' where node = $1`, [PC])
    await say('quota', '電腦離線時的額度')
    await w.db.query('update relay.asn_presence set updated_at = now() where node = $1', [PC])
    await say('login', '登入失效')
    await say('quota', '第二次額度')
    await pull()
    const everyone = ['電腦離線時的額度', '登入失效', '第二次額度']
    assert.deepEqual(phone.unread(), everyone)
    if (!on) assert.deepEqual(pc.unread(), everyone.slice(1), '離線的電腦收不到那一則')
    const webHad = web.unread()
    assert.equal(webHad.includes('登入失效'), false, '登入失效不寄給網頁')
    await web.read()
    await phone.sync(); await pc.sync()
    assert.deepEqual(phone.unread(), everyone.filter(x => !webHad.includes(x)), '網頁沒收到的登入失效，手機還是未讀')
    await say('quota', '第三次額度'); await say('compact', '交接')
    await pull()
    await pc.read()
    await phone.sync()
    assert.deepEqual(phone.unread(), [], '電腦看過，手機跟著消')
    await say('login', '又登入失效')
    await pull()
    await phone.read()
    await pc.sync()
    assert.deepEqual(pc.unread(), [], '手機看過，電腦跟著消')
    const keys = (await all(w.db, 'select key from relay.read_marks')).map(r => r.key)
    assert.ok(keys.length >= 5 && keys.every(k => /^notice:\d{1,2}$/.test(k)), keys.join())
  })
}

test('#8658 後台收下全部位子，存回來的時間一毫秒都不差', { skip }, async () => {
  const w = await world({ on: false })
  const marks = Array.from({ length: NOTICE_SLOTS }, (_, i) => ({ key: `notice:${i}`, at: Date.now() - 86_400_000 + i * 7_777_773 % 86_000_000 }))
  const r = await w.ok(w.e.call(PC, U1, 'read_sync', { marks }))
  assert.equal('dropped' in r, false)
  assert.deepEqual(r.marks, Object.fromEntries(marks.map(m => [m.key, m.at])))
  assert.equal(await one(w.db, 'select count(*)::int from relay.read_marks'), NOTICE_SLOTS)
})
