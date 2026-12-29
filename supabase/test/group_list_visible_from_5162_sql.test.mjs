import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { readMigration } from '../tools/schema-lib.mjs'
import { dmFixture, one, U1, U2, PHN, W1, W2, Q2 } from './_dm_fixture.mjs'

closeAtEnd()
const FILE = '20261228110000_group_list_visible_from.sql'
const mig = readMigration(FILE), down = readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
const { open, skip } = await dmFixture()
const SIG = 'public.asn_relay_group_list(text, boolean, uuid)'
const body = db => one(db, `select prosrc from pg_proc where oid = '${SIG}'::regprocedure`)
const put = async (db, next) => {
  const def = await one(db, `select pg_get_functiondef('${SIG}'::regprocedure)`)
  await db.exec(def.replace(await body(db), () => next))
}

async function world() {
  const { db, rpc } = await open()
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  for (const text of ['一', '二', '三']) await rpc('asn_relay_room_post', { p_node: W1, p_agent: 'p01', p_room: g.id, p_body: text, p_mentions: [] })
  const joined = await one(db, 'select last_seq::int from relay.rooms where id = $1', [g.id])
  assert.deepEqual(await rpc('asn_relay_group_ai_add', { p_user: U1, p_node: PHN, p_room: g.id, p_keys: [`${W2}~p02`] }).then(r => r.error ?? null), null)
  await rpc('asn_relay_room_post', { p_node: W1, p_agent: 'p01', p_room: g.id, p_body: '四', p_mentions: [] })
  const list = (node, user = null, owner = false) => rpc('asn_relay_group_list', { p_node: node, p_owner: owner, p_signed_user: user })
  return { db, rpc, g, joined, list }
}
const starts = out => out.rooms.flatMap(r => r.mine.map(m => [m.member, m.visible_from_seq]))

async function everyoneSeesOwnStart({ db, rpc, joined, list }) {
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  assert.deepEqual(starts(await list(W1)), [[`${W1}~p01`, 0]], '一開始就在的從頭看得到')
  assert.deepEqual(starts(await list(W2)), [[`${W2}~p02`, joined]], '中途加入的從加入那時算起')
  assert.ok(joined > 0)
  assert.deepEqual(starts(await list(PHN, U1)), [[`~u:${U1}`, 0]])
  const rooms = [...(await list(W1)).rooms, ...(await list(W2)).rooms, ...(await list(PHN, U1)).rooms]
  assert.equal(JSON.stringify(rooms.map(r => r.members)).includes('visible_from_seq'), false, '成員名單不帶每個人的起點')
  assert.deepEqual((await list(Q2, U2)).rooms, [], '別人的設備看不到這個群')
  assert.equal(await one(db, 'select count(*)::int from relay.room_members where visible_from_seq > 0'), 1)
}

test('#5162 開關打開：每位成員拿到自己從哪一號開始看得到，中途加入的不是 0，拿不到別人的', { skip }, async () => {
  await everyoneSeesOwnStart(await world())
})

test('#5162 開關關著：回應和沒有這張時逐字相同', { skip }, async () => {
  const w = await world()
  const seen = async () => JSON.stringify([await w.list(W1), await w.list(W2), await w.list(PHN, U1), await w.list(PHN)])
  const now = await seen()
  await w.db.exec(down)
  assert.equal(now, await seen())
  assert.doesNotMatch(now, /visible_from_seq/)
  assert.match(now, /"read_seq"/)
})

test('#5162 開關打開時，除了多的那一欄，其他一字不差', { skip }, async () => {
  const w = await world()
  await w.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  const seen = async () => [await w.list(W1), await w.list(W2), await w.list(PHN, U1)]
  const now = await seen()
  for (const out of now) for (const r of out.rooms) for (const m of r.mine) {
    assert.equal(typeof m.visible_from_seq, 'number')
    delete m.visible_from_seq
  }
  await w.db.exec(down)
  assert.deepEqual(now, await seen())
})

test('#5162 還原驗證：拿掉「只給自己的成員」、不看開關、一律回 0，都要紅', { skip }, async () => {
  const cuts = [
    ["where rm.room_id = r.id and rm.left_at is null\n           and relay.room_member_is_mine(rm.member, p_node, p_owner, v_u, r.tenant_id, v_t)\n      ), cut as", "where rm.room_id = r.id and rm.left_at is null\n      ), cut as"],
    ["'visible_from_seq', rm.visible_from_seq", "'visible_from_seq', 0"],
  ]
  for (const [from, to] of cuts) {
    const w = await world()
    const now = await body(w.db)
    assert.equal(now.split(from).length, 2, from)
    await put(w.db, now.replace(from, () => to))
    await assert.rejects(everyoneSeesOwnStart(w), { code: 'ERR_ASSERTION' })
  }
  const w = await world()
  await put(w.db, (await body(w.db)).replace('case when (select relay.dm_rooms_on_node(p_node))', 'case when true'))
  assert.match(JSON.stringify(await w.list(W1)), /visible_from_seq/)
})

test('#5162 重跑不重複加；回復檔只拿掉這一欄；換行是 CRLF 也接得上；內容不認得就停下來', { skip }, async () => {
  assert.deepEqual(destructiveParts(mig), [])
  assert.deepEqual(destructiveParts(down), [])
  const { db } = await open()
  const run = async sql => { await db.exec(sql); return body(db) }
  const patched = await body(db)
  assert.equal(patched.split("'visible_from_seq'").length, 2)
  assert.equal(await run(mig), patched)
  const prev = await run(down)
  assert.doesNotMatch(prev, /'visible_from_seq'/)
  assert.equal(await run(down), prev)
  assert.equal(await run(mig), patched)
  await put(db, prev.replaceAll('\n', '\r\n'))
  assert.equal(await run(mig), patched)
  await put(db, patched.replaceAll('\n', '\r\n'))
  assert.equal(await run(down), prev)
  await put(db, prev.replaceAll('order by rm.member)', 'order by rm.member desc)'))
  await assert.rejects(db.exec(mig), /內容和預期不同/)
})
