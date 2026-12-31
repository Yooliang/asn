import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { browser, get, id, PC, phone, post, skip, world } from './_retry_world.mjs'
import { linkedWorld } from './_uplink_world.mjs'
import { uplinkRequest } from './_uplink_call.mjs'
import { tokenOf } from './_relay_entry.mjs'
import { readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const MIG = '20261224430000_link_uplink_once.sql'
const mail = (body, extra = {}) => ({ to_node: PC, to_agent: 'p01', body, ...extra })
const clock = () => Math.floor(Date.now() / 1000)

async function setup(t) {
  const w = await world()
  const link = linkedWorld(t, w)
  const count = async (sql, args = []) => Number((await w.db.query(`select count(*) n from ${sql}`, args)).rows[0].n)
  return {
    w, link,
    used: () => count('relay.link_uplink_used'),
    letters: (body) => count('relay.messages where body = $1', [body]),
    async play(req) { const res = await w.handle(req.clone()); return { status: res.status, body: await res.json() } },
    once: async (jti, exp = clock() + 30) => (await w.db.query('select public.asn_relay_link_uplink_once($1, $2) r', [jti, exp])).rows[0].r,
  }
}

test('#6940 不能重送的動作，同一個請求原樣再來：第二次回 409、不再做一次；設備與網頁都一樣', { skip }, async (t) => {
  const s = await setup(t)
  for (const [who, body, more] of [[phone, '設備只寄一次', {}], [browser, '網頁只寄一次', { s: tokenOf(browser.user, browser.web.session), d: browser.web.device }]]) {
    const conn = await s.link.connect(who)
    const req = uplinkRequest(conn, { a: 'send', b: mail(body), ...more })
    const all = [await s.play(req), await s.play(req), ...await Promise.all([s.play(req), s.play(req)])]
    assert.deepEqual(all.map((r) => r.status), [200, 409, 409, 409], JSON.stringify(all[0].body))
    assert.deepEqual(all[1].body, { error: 'duplicate_call' })
    assert.equal(await s.letters(body), 1)
    assert.equal((await s.play(uplinkRequest(conn, { a: 'send', b: mail(body), ...more }))).status, 200)
    assert.equal(await s.letters(body), 2)
  }
  assert.equal(await s.used(), 4)
})

test('#6940 能安全重送的動作不記編號：讀取照回，帶 client_id 的信回第一次那封、只有一封', { skip }, async (t) => {
  const s = await setup(t)
  const conn = await s.link.connect(phone)
  const read = uplinkRequest(conn, { a: 'whoami', b: null })
  assert.deepEqual([(await s.play(read)).status, (await s.play(read)).status], [200, 200])
  const room = uplinkRequest(conn, { a: 'room_read', q: { room: s.w.room, since: '0' }, b: null, s: tokenOf(phone.user) })
  assert.deepEqual([(await s.play(room)).status, (await s.play(room)).status, await s.used()], [200, 200, 0])
  const keyed = uplinkRequest(conn, { a: 'send', b: mail('帶鍵的信', { client_id: id(78) }) })
  const [a, b] = [await s.play(keyed), await s.play(keyed)]
  assert.deepEqual([a.status, b.status, b.body.id], [200, 200, a.body.id])
  assert.deepEqual([await s.letters('帶鍵的信'), await s.used()], [1, 0])
})

test('#6940 撤銷的節點不留編號，也做不了事', { skip }, async (t) => {
  const s = await setup(t)
  const conn = await s.link.connect(phone)
  await s.w.db.exec(`update relay.nodes set status = 'suspended' where id = '${conn.node}'`)
  assert.equal((await s.play(uplinkRequest(conn, { a: 'send', b: mail('撤銷後') }))).status, 401)
  assert.deepEqual([await s.letters('撤銷後'), await s.used()], [0, 0])
})

test('#6940 編號留到憑證到期後兩分鐘，過期的下次記的時候順手清、一次最多一百筆；過期太久的憑證一律不收', { skip }, async (t) => {
  const s = await setup(t)
  assert.deepEqual([await s.once('one'), await s.once('one'), await s.once('two')], [true, false, true])
  assert.deepEqual([await s.once('late', clock() - 60), await s.once('late', clock() - 60), await s.once('gone', clock() - 130), await s.once(null), await s.once('none', null)], [true, false, false, false, false])
  const keep = (await s.w.db.query("select extract(epoch from keep_until)::bigint - $1::bigint d from relay.link_uplink_used where jti = 'one'", [clock()])).rows[0].d
  assert.ok(Number(keep) >= 145 && Number(keep) <= 151, String(keep))
  await s.w.db.exec("insert into relay.link_uplink_used select 'old-' || i, now() - interval '1 second' from generate_series(1, 130) i")
  await s.once('three')
  assert.equal(await s.used(), 130 - 100 + 4)
  await s.once('four')
  assert.equal(await s.used(), 5)
})

test('#6940 資料表與函式只給後台；回復檔拿得掉，拿掉後能安全重送的照走、不能重送的不做', { skip }, async (t) => {
  const s = await setup(t)
  for (const role of ['anon', 'authenticated']) {
    await s.w.db.exec(`set role ${role}`)
    await assert.rejects(s.once('x'), /permission denied/)
    await assert.rejects(s.used(), /permission denied/)
    await s.w.db.exec('reset role')
  }
  const conn = await s.link.connect(phone)
  await s.w.db.exec(readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`))
  assert.equal((await s.link.send(conn, 'whoami', get(phone))).status, 200)
  assert.equal((await s.link.send(conn, 'send', post(phone, mail('沒記就不寄')))).status, 500)
  assert.equal(await s.letters('沒記就不寄'), 0)
  await s.w.db.exec(readMigration(MIG))
  assert.equal(await s.once('back'), true)
})
