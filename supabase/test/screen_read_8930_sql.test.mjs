import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import { HASH, OTHER, PC, PH, PH_OLD, caps, boot, files, rd, read, rpc, skip } from './_perm_ask_boot.mjs'

const F = '20261231071000_screen_read.sql'
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const SCREEN = { text: 'Do you want to proceed?', options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }], lang: 'zh-Hant' }
const READING = { plain: '它問要不要繼續', options: [{ n: 1, plain: '繼續' }, { n: 2, plain: '不要' }] }

closeAtEnd()

const open = async () => {
  const db = await boot({ upTo: () => true })
  for (const n of [PC, PH, OTHER]) assert.deepEqual(await caps(db, n, { screen_read: 1 }), { ok: true }, n)
  return db
}
const ask = (db, o = {}) => rpc(db, 'asn_relay_screen_read_ask', { p_node: o.node ?? PC, p_hash: o.hash ?? HASH, p_screen: JSON.stringify(o.screen ?? SCREEN) })
const take = (db, node = PH) => rpc(db, 'asn_relay_screen_read_take', { p_node: node })
const answer = (db, id, reading = READING, node = PH) => rpc(db, 'asn_relay_screen_read_answer', { p_node: node, p_id: id, p_reading: reading === null ? null : JSON.stringify(reading) })
const get = (db, id, node = PC) => rpc(db, 'asn_relay_screen_read_get', { p_node: node, p_id: id })
const sweeps = async db => (await db.query("select schedule, command from cron.job where jobname = 'asn-screen-read-sweep'")).rows
const rows = async db => (await db.query('select node, reader, status, screen, reading from relay.screen_reads')).rows

test('#8930 靜態：版本號沒撞、包在交易裡、沒有註解、只給 service_role，退回去乾淨', { skip }, async () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|grant [^;]*to (anon|authenticated|public)/)
  }
  assert.deepEqual(destructiveParts(mig), [], '自動部署不會停下來等人')
  const db = await open()
  await db.exec(down)
  assert.deepEqual(await sweeps(db), [], '清理的排程也退掉')
  assert.equal((await caps(db, PC, { screen_read: 1 })).error, 'bad_request')
  assert.deepEqual(await caps(db, PC, { ask_show: 2, dm_sync: 1 }), { ok: true })
  await db.exec(mig)
  assert.deepEqual(await caps(db, PC, { screen_read: 1 }), { ok: true })
})

test('#8930 請自己另一台讀：那一台領到、回答，問的那台拿到，拿完就不留', { skip }, async () => {
  const db = await open()
  const asked = await ask(db)
  assert.deepEqual([asked.ok, asked.nobody, asked.bell_topic], [true, undefined, `bell-${PH}`])
  assert.deepEqual(await get(db, asked.id), { ok: true, status: 'waiting' })
  assert.deepEqual(await take(db), { ok: true, asks: [{ id: asked.id, screen: SCREEN }] })
  assert.deepEqual((await take(db)).asks, [], '同一件不領兩次')
  assert.deepEqual(await answer(db, asked.id), { ok: true, bell_topic: `bell-${PC}` })
  assert.deepEqual((await rows(db)).map(r => [r.status, r.screen]), [['ready', null]], '答完就把畫面清掉')
  assert.deepEqual(await get(db, asked.id), { ok: true, status: 'ready', hash: HASH, reading: READING })
  assert.deepEqual(await rows(db), [])
  assert.equal((await get(db, asked.id)).error, 'not_found')
})

test('#8930 別人的設備領不到、答不了、看不到', { skip }, async () => {
  const db = await open()
  const { id } = await ask(db)
  assert.deepEqual((await take(db, OTHER)).asks, [])
  assert.deepEqual((await take(db, PC)).asks, [])
  await take(db)
  assert.equal((await answer(db, id, READING, OTHER)).error, 'not_found')
  assert.equal((await answer(db, id, READING, PC)).error, 'not_found')
  assert.equal((await get(db, id, OTHER)).error, 'not_found')
  assert.equal((await get(db, id, PH)).error, 'not_found')
  await answer(db, id)
  for (const n of [OTHER, PH, PH_OLD]) assert.equal((await get(db, id, n)).error, 'not_found', '答好了也只有問的那台拿得到')
  assert.equal((await rows(db)).length, 1)
  assert.deepEqual(await ask(db, { node: OTHER }), { ok: true, nobody: true }, '只有一台的人沒有別台可問')
  await db.query("update relay.nodes set owner_user = (select owner_user from relay.nodes where id = $1) where id = $2", [OTHER, PH])
  await db.query("update relay.screen_reads set status = 'waiting', reading = null, screen = '{}'")
  assert.deepEqual((await take(db)).asks, [], '設備換了主人，之前問的也不給')
})

test('#8930 找哪一台：會讀的、在線的、手上沒有別件的，最近在用的先', { skip }, async () => {
  const db = await open()
  await caps(db, PH_OLD, { screen_read: 1 })
  await db.query("update relay.nodes set last_active_at = now() - interval '1 hour' where id = $1", [PH])
  await db.query('update relay.nodes set last_active_at = now() where id = $1', [PH_OLD])
  const readerOf = async id => (await db.query('select reader from relay.screen_reads where id = $1', [id])).rows[0]?.reader
  const [one, two, three] = [await ask(db), await ask(db), await ask(db)]
  assert.deepEqual([await readerOf(one.id), await readerOf(two.id), three.nobody], [PH_OLD, PH, true])
  await db.exec('delete from relay.screen_reads')
  await caps(db, PH_OLD, { ask_show: 2 })
  assert.equal(await readerOf((await ask(db)).id), PH, '不會讀的不找')
  await db.exec('delete from relay.screen_reads')
  await db.query("update relay.asn_presence set updated_at = now() - interval '1 day', live_until = null where node = $1", [PH])
  assert.equal((await ask(db)).nobody, true, '離線的不找')
})

test('#8930 讀不出來、放太久、一小時問太多次、內容不對', { skip }, async () => {
  const db = await open()
  const first = await ask(db)
  await take(db)
  assert.equal((await answer(db, first.id, null)).ok, true)
  assert.deepEqual(await get(db, first.id), { ok: true, status: 'failed' })
  const late = await ask(db)
  await db.exec("update relay.screen_reads set expires_at = now() - interval '1 second'")
  assert.deepEqual((await take(db)).asks, [])
  assert.deepEqual(await get(db, late.id), { ok: true, status: 'failed' })
  for (const bad of [{ hash: 'x' }, { screen: [] }, { screen: { text: '長'.repeat(11000) } }]) assert.equal((await ask(db, bad)).error, 'bad_request')
  for (let i = 2; i < 30; i++) {
    assert.ok((await ask(db)).id, String(i))
    await db.exec('delete from relay.screen_reads')
  }
  assert.equal((await ask(db)).nobody, true, '超過就當沒有別台')
})

test('#8930 沒有人再問，過期的畫面也每分鐘清一次，還沒到的不動', { skip }, async () => {
  const db = await open()
  const old = await ask(db)
  await db.exec("update relay.screen_reads set expires_at = now() - interval '1 second'")
  await caps(db, PH_OLD, { screen_read: 1 })
  const [job, ...more] = await sweeps(db)
  assert.deepEqual([job.schedule, more], ['* * * * *', []])
  await db.query("insert into relay.screen_reads (node, reader, hash, screen) values ($1, $2, $3, '{}')", [PC, PH_OLD, HASH])
  await db.exec(job.command)
  const left = (await db.query('select id, reader from relay.screen_reads')).rows
  assert.deepEqual(left.map(r => r.reader), [PH_OLD])
  assert.notEqual(left[0].id, old.id)
})
