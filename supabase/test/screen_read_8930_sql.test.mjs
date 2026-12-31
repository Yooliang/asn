import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import { HASH, OTHER, PC, PH, PH_OLD, T2, U1, U2, caps, boot, files, rd, read, rpc, skip } from './_perm_ask_boot.mjs'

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
const made = async db => (await db.query(`select p.proname name from pg_proc p where p.proname like '%screen_read%' and p.proname not like 'ledger%'
  union all select c.relname from pg_class c where c.relkind = 'r' and c.relname like 'screen_read%' order by 1`)).rows.map(r => r.name)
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
  assert.deepEqual(await made(db), [], '函式和表都退掉')
  assert.equal((await db.query("select count(*)::int n from relay.nodes where caps ? 'screen_read'")).rows[0].n, 0, '記過的能力也拿掉')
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
})

test('#8930 中途換了主人或被停用的設備，領不到、答不了、拿不到', { skip }, async () => {
  const db = await open()
  const now = async (node, owner, status = 'active') => db.query('update relay.nodes set owner_user = $2, status = $3 where id = $1', [node, owner, status])
  const { id } = await ask(db)
  for (const [node, act] of [[PH, () => take(db)], [PH, () => answer(db, id)], [PC, () => get(db, id)]]) {
    for (const [owner, status] of [[U2, 'active'], [U1, 'disabled']]) {
      await now(node, owner, status)
      const got = await act()
      assert.deepEqual(got.asks ?? got.error, got.asks ? [] : 'not_found', `${node} ${status}`)
      await now(node, U1)
    }
    assert.equal((await act()).ok, true, '換回來就可以')
  }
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
  await db.query("update relay.asn_presence set updated_at = now() where node = $1", [PH])
  const finds = async (sql, args, back) => {
    await db.query(sql, args)
    const got = await ask(db)
    await db.query(back, args.slice(0, 1))
    await db.exec('delete from relay.screen_reads')
    return got.nobody !== true
  }
  assert.equal(await finds("update relay.nodes set caps_at = now() - interval '1 day' where id = $1", [PH], 'update relay.nodes set caps_at = now() where id = $1'), false, '很久沒說自己會讀的不找')
  assert.equal(await finds("update relay.nodes set kind = 'cloud' where id = $1", [PH], 'update relay.nodes set kind = null where id = $1'), false, '雲端代理不找')
  assert.equal(await finds("update relay.nodes set kind = 'web', key_hash = 'web:' || id, created_via = 'web-login', platform = 'web' where id = $1", [PH], "update relay.nodes set kind = null, key_hash = 'k-' || id, created_via = null, platform = null where id = $1"), false, '網頁不找')
  assert.equal(await finds("update relay.nodes set status = 'disabled' where id = $1", [PH], "update relay.nodes set status = 'active' where id = $1"), false, '停用的不找')
  assert.equal(await finds("update relay.nodes set status = 'disabled' where id = $1", [PC], "update relay.nodes set status = 'active' where id = $1"), false, '問的那台停用了也不給')
  assert.equal(await finds('update relay.nodes set owner_user = $2 where id = $1', [PH, U2], `update relay.nodes set owner_user = '${U1}' where id = $1`), false, '同一個空間裡別人的也不找')
  await db.query('delete from relay.device_keys where node = $1', [PH])
  const home = (await db.query('select tenant_id from relay.nodes where id = $1', [PH])).rows[0].tenant_id
  assert.equal(await finds('update relay.nodes set tenant_id = $2 where id = $1', [PH, T2], `update relay.nodes set tenant_id = '${home}' where id = $1`), false, '不在同一個空間的不找')
  assert.equal(await finds('select $1::text', [PH], 'select $1::text'), true, '都復原就找得到')
})

test('#8930 讀不出來、放太久、一小時問太多次、內容不對', { skip }, async () => {
  const db = await open()
  const first = await ask(db)
  await take(db)
  assert.equal((await answer(db, first.id, null)).ok, true)
  assert.deepEqual(await get(db, first.id), { ok: true, status: 'failed' })
  const late = await ask(db)
  await take(db)
  assert.equal((await ask(db)).nobody, true, '領走還在讀的，不再塞別件')
  await db.exec("update relay.screen_reads set expires_at = now() - interval '1 second'")
  assert.deepEqual(await get(db, late.id), { ok: true, status: 'failed' })
  const stuck = await ask(db)
  await db.exec("update relay.screen_reads set expires_at = now() - interval '1 second'")
  assert.deepEqual((await take(db)).asks, [], '過期的領不到')
  assert.notEqual((await ask(db)).id ?? stuck.id, stuck.id, '過期的不佔位子')
  await db.exec('delete from relay.screen_reads')
  const early = await ask(db)
  assert.equal((await answer(db, early.id)).error, 'not_found', '沒領的不能先答')
  await take(db)
  for (const bad of ['[]', JSON.stringify({ plain: '長'.repeat(3000) })]) assert.equal((await rpc(db, 'asn_relay_screen_read_answer', { p_node: PH, p_id: early.id, p_reading: bad })).error, 'bad_request')
  await db.exec("update relay.screen_reads set expires_at = now() - interval '1 second'")
  assert.equal((await answer(db, early.id)).error, 'not_found', '過期的不能答')
  await db.exec("update relay.screen_reads set expires_at = now() + interval '1 minute'")
  assert.equal((await answer(db, early.id)).ok, true)
  assert.equal((await answer(db, early.id)).error, 'not_found', '答過的不能再答')
  await get(db, early.id)
  for (const bad of [{ hash: 'x' }, { screen: [] }, { screen: { text: '長'.repeat(11000) } }]) assert.equal((await ask(db, bad)).error, 'bad_request')
  for (let i = 5; i < 30; i++) {
    assert.ok((await ask(db)).id, String(i))
    await db.exec('delete from relay.screen_reads')
  }
  assert.equal((await ask(db)).nobody, true, '超過就當沒有別台')
  await db.exec("update relay.screen_read_counts set hour = hour - interval '1 hour'")
  assert.ok((await ask(db)).id, '下一個小時重新算')
  await db.exec("delete from relay.screen_reads; update relay.screen_read_counts set hour = hour - interval '2 days'")
  await ask(db)
  assert.equal((await db.query('select count(*)::int n from relay.screen_read_counts')).rows[0].n, 1, '舊的次數會清掉')
})

test('#8930 沒有人再問，過期的畫面也每分鐘清一次，還沒到的不動', { skip }, async () => {
  const db = await open()
  const old = await ask(db)
  await db.exec("update relay.screen_reads set expires_at = now() - interval '1 second'")
  await caps(db, PH_OLD, { screen_read: 1 })
  const [job, ...more] = await sweeps(db)
  assert.deepEqual([job.schedule, more], ['* * * * *', []])
  await db.query("insert into relay.screen_reads (node, reader, owner_user, hash, screen) values ($1, $2, $3, $4, '{}')", [PC, PH_OLD, U1, HASH])
  await db.exec(job.command)
  const left = (await db.query('select id, reader from relay.screen_reads')).rows
  assert.deepEqual(left.map(r => r.reader), [PH_OLD])
  assert.notEqual(left[0].id, old.id)
})

test('#8930 登入的人和沒登入的人都叫不到這幾支函式，也讀不到兩張表；一筆最多放一分鐘', { skip }, async () => {
  const db = await open()
  const fns = (await db.query("select p.oid::regprocedure::text fn, n.nspname = 'public' outside from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname ~ '^(asn_relay_)?screen_read'")).rows
  assert.equal(fns.length, 7)
  for (const { fn, outside } of fns) {
    for (const role of ['anon', 'authenticated']) assert.equal((await db.query("select has_function_privilege($1, $2, 'execute') ok", [role, fn])).rows[0].ok, false, `${role} ${fn}`)
    if (outside) assert.equal((await db.query("select has_function_privilege('service_role', $1, 'execute') ok", [fn])).rows[0].ok, true, fn)
  }
  for (const table of ['relay.screen_reads', 'relay.screen_read_counts']) {
    assert.equal((await db.query('select relrowsecurity ok from pg_class where oid = $1::regclass', [table])).rows[0].ok, true, table)
    for (const role of ['anon', 'authenticated']) assert.equal((await db.query("select has_table_privilege($1, $2, 'select') ok", [role, table])).rows[0].ok, false, `${role} ${table}`)
  }
  await ask(db)
  assert.equal((await db.query("select expires_at - created_at = interval '1 minute' ok from relay.screen_reads")).rows[0].ok, true)
})
