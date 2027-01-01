import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { bare, compatWorlds, fnOf, lastBody, PHONE_WIN, rowIds } from './_dm_world.mjs'
import { relayEntry } from './_relay_entry_pair.mjs'
import { all, one, AI1, AI2, ME, P1, PHN, U1, W1, W2 } from './_dm_fixture.mjs'

closeAtEnd()
const MIG = '20261231161000_send_room_place.sql'
const DOWN = `../rollback/${MIG.replace('.sql', '_down.sql')}`
const { skip, world } = await compatWorlds()
const uuid = () => crypto.randomUUID()
const okBody = r => { assert.equal(r.status, 200, JSON.stringify(r)); return r.body }
const place = ({ id, room, seq }) => ({ id, room, seq })
const roomOf = (w, a, b) => one(w.db, `select id from relay.rooms where kind = 'pair' and least(pair_a collate "C", pair_b collate "C") = least($1 collate "C", $2 collate "C") and greatest(pair_a collate "C", pair_b collate "C") = greatest($1 collate "C", $2 collate "C")`, [a, b])
const alias = w => one(w.db, `select public.asn_person_alias('${U1}')`)
const bodyAt = (w, r) => one(w.db, 'select body from relay.room_messages where room_id = $1 and seq = $2', [r.room, r.seq])

test('#9409 寄信的回應帶房間和序號：本人寄夥伴、夥伴回本人、夥伴之間、語音，都對得到帳本那一則', { skip }, async () => {
  const w = await world()
  const { room } = await w.ok(w.e.call(PHN, U1, 'pair_open', { partner_id: P1 }))
  const ask = okBody(await w.phone.send(W1, 'p01', '進度？'))
  const back = okBody(await w.ai1.send(PHN, await alias(w), '做完了', { reply_to: ask.id }))
  const voice = okBody(await w.phone.send(W1, 'p01', '用說的', { voice: true, client_id: uuid() }))
  assert.deepEqual([ask, back, voice].map(r => [r.room, r.seq]), [[room, 1], [room, 2], [room, 3]])
  const peer = okBody(await w.ai1.send(W2, 'p02', '夥伴之間'))
  assert.deepEqual([peer.room, peer.seq], [await roomOf(w, AI1, AI2), 1])
  assert.notEqual(peer.room, room)
  assert.deepEqual(await Promise.all([ask, back, voice, peer].map(r => bodyAt(w, r))), ['進度？', '做完了', '用說的', '夥伴之間'])
  const listed = (await w.ok(w.e.call(PHN, U1, 'room_list', { pairs: true }))).pairs.map(p => p.room)
  assert.ok(listed.includes(room), JSON.stringify(listed))
})

test('#9409 重送同一封：回原本那一則的房間和序號，沒有多寄；兩條認重複的路都一樣', { skip }, async () => {
  const w = await world()
  okBody(await w.phone.send(W1, 'p01', '前一則'))
  const key = uuid()
  const first = okBody(await w.phone.send(W1, 'p01', '同一封', { client_id: key }))
  okBody(await w.phone.send(W1, 'p01', '後一則'))
  assert.equal(first.seq, 2)
  assert.deepEqual(okBody(await w.phone.send(W1, 'p01', '同一封', { client_id: key })), place(first))
  const again = await w.rpc('asn_relay_send_idem', { p_client_id: key, p_from_node: PHN, p_from_agent: PHONE_WIN, p_to_node: W1, p_to_agent: 'p01', p_body: '同一封', p_reply_to: null, p_signed_user: U1, p_as_person: true })
  assert.deepEqual(again, { ...place(first), duplicate: true })
  assert.equal(await one(w.db, 'select count(*)::int from relay.room_messages'), 3)
})

test('#9409 兩次同時送：第二次查重時第一封還沒寫好，由資料庫認出來，回的也是第一封那一則', { skip }, async () => {
  const w = await world()
  const key = uuid()
  const first = okBody(await w.phone.send(W1, 'p01', '搶著送', { client_id: key }))
  const late = relayEntry(w.db, (fn, args) => fn === 'asn_relay_send_lookup' ? null : w.rpc(fn, args))
  const again = okBody(await late.call(PHN, U1, 'send', { to_node: W1, to_agent: 'p01', from_agent: PHONE_WIN, body: '搶著送', as_person: true, client_id: key }))
  assert.deepEqual(again, place(first))
  assert.equal(await one(w.db, 'select count(*)::int from relay.room_messages'), 1)
})

test('#9409 搬進對話的舊信重送：帶它搬到的那一格', { skip }, async () => {
  const w = await world()
  const key = uuid(), old = uuid()
  const { room, seq } = await w.moved({ rows: [{ id: old, node: W1, agent: 'p01' }] })
  await w.db.query('update relay.messages set client_id = $1 where id = $2', [key, old])
  assert.deepEqual(okBody(await w.phone.send(W1, 'p01', '搬過來的', { client_id: key })), { id: old, room, seq })
})

test('#9409 只看不收：每封帶的房間和序號跟收信同一組；系統通知和沒進對話的舊信沒有', { skip }, async () => {
  const w = await world({ on: false })
  okBody(await w.phone.send(W1, 'p01', '打開之前的'))
  await w.turn(true)
  const sent = okBody(await w.phone.send(W1, 'p01', '給你'))
  await w.db.exec(`insert into relay.messages(from_node, to_node, to_agent, body, kind, tenant_id) select '${PHN}', '${W1}', 'p01', '系統的', 'sys:waiting', tenant_id from relay.nodes where id = '${W1}'`)
  const seen = await w.ai1.peek()
  const where = list => list.map(m => [m.body, 'room' in m, 'seq' in m, m.room, m.seq])
  assert.deepEqual(where(seen.messages), [['打開之前的', false, false, undefined, undefined], ['給你', true, true, sent.room, sent.seq], ['系統的', false, false, undefined, undefined]])
  assert.equal(seen.count, 3)
  assert.deepEqual(where(await w.ai1.recv()), where(seen.messages))
})

test('#9409 開關關著：寄信、重送、只看不收的回應跟以前逐項相同；開過再關，重送也不帶', { skip }, async () => {
  const w = await world({ on: false })
  const shape = async () => {
    const key = uuid()
    const sent = await w.phone.send(W1, 'p01', '一', { client_id: key }), again = await w.phone.send(W1, 'p01', '一', { client_id: key })
    const seen = await w.ai1.peek()
    await w.ai1.ack(seen.messages.map(m => m.id))
    return rowIds([sent, again, seen])
  }
  const now = await shape()
  await w.db.exec(readMigration(DOWN))
  assert.equal(now, await shape())
  await w.db.exec(runnable(readMigration(MIG)))
  const inRoom = uuid()
  await w.turn(true)
  const later = okBody(await w.phone.send(W1, 'p01', '二', { client_id: inRoom }))
  assert.equal(typeof later.room, 'string')
  await w.turn(false)
  assert.deepEqual(okBody(await w.phone.send(W1, 'p01', '二', { client_id: inRoom })), { id: later.id })
  const again = await w.rpc('asn_relay_send_idem', { p_client_id: inRoom, p_from_node: PHN, p_from_agent: PHONE_WIN, p_to_node: W1, p_to_agent: 'p01', p_body: '二', p_reply_to: null, p_signed_user: U1, p_as_person: true })
  assert.deepEqual(again, { id: later.id, duplicate: true })
})

test('#9409 開關開著但沒進對話的（名單上沒有這位）：照舊寄出，不帶房間', { skip }, async () => {
  const w = await world()
  const r = okBody(await w.phone.send(W1, '沒有這位', '有人嗎'))
  assert.deepEqual([typeof r.id, 'room' in r, 'seq' in r], ['string', false, false])
  assert.equal(await w.stored(), 1)
})

test('#9409 還沒套這次的資料庫更新：信照寄，回應只是沒有房間', { skip }, async () => {
  const w = await world()
  await w.db.exec(readMigration(DOWN))
  const key = uuid()
  const r = okBody(await w.phone.send(W1, 'p01', '先部署函式', { client_id: key }))
  assert.deepEqual(Object.keys(r).sort(), ['id', 'recipient_quota'])
  assert.deepEqual(okBody(await w.phone.send(W1, 'p01', '先部署函式', { client_id: key })), { id: r.id })
  await w.db.exec(runnable(readMigration(MIG)))
  assert.deepEqual(okBody(await w.phone.send(W1, 'p01', '先部署函式', { client_id: key })), { id: r.id, room: await roomOf(w, ME, AI1), seq: 1 })
})

test('#9409 回復檔換回上一版，新函式只給後台用', { skip }, async () => {
  const down = readMigration(DOWN), mig = readMigration(MIG)
  const redefined = [...mig.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]).filter(n => n !== 'relay.dm_sent_reply')
  assert.equal(redefined.length, 4)
  for (const n of redefined) assert.equal(fnOf(down, n), lastBody(n, MIG), n)
  const w = await world()
  const funcs = async () => Object.fromEntries((await all(w.db, `select p.oid::regprocedure::text f, p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay')`)).map(r => [r.f, bare(r.s)]))
  const now = await funcs()
  const who = r => one(w.db, `select has_function_privilege('${r}', 'relay.dm_sent_reply(text, uuid)', 'execute')`)
  assert.deepEqual([await who('anon'), await who('authenticated'), await who('service_role')], [false, false, true])
  await w.db.exec(down)
  assert.ok(!('relay.dm_sent_reply(text,uuid)' in await funcs()))
  await w.db.exec(runnable(mig))
  assert.deepEqual(await funcs(), now)
})
