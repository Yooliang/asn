import { closeAtEnd } from './_pglite_close.mjs'
import { boot, files, PC, rd, rpc, skip } from './_perm_ask_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const F = '20261220230000_drop_roster_bell_at.sql'
const sql = p => rd(fs.readFileSync(new URL(p, import.meta.url), 'utf8'))
const mig = sql(`../migrations/${F}`)
const down = sql(`../rollback/${F.replace('.sql', '_down.sql')}`)
const splitDown = sql('../rollback/20261219140000_roster_bell_split_down.sql')
const mergeDown = sql('../rollback/20261219120000_roster_bell_merge_down.sql')

const column = async db => (await db.query(`select data_type from information_schema.columns where table_schema = 'relay' and table_name = 'nodes' and column_name = 'roster_bell_at'`)).rows
const mentions = async db => (await db.query(`select p.proname from pg_proc p where p.prosrc ilike '%roster_bell_at%'`)).rows.map(r => r.proname)
const roster = (db, status) => rpc(db, 'asn_relay_roster', { p_node: PC, p_agents: JSON.stringify([{ name: '小幫手', status, engine: 'claude' }]) })
const full = () => boot({ upTo: () => true })

test('靜態：版本號沒撞、只拿掉這一個欄位、回復檔原樣加回', () => {
  assert.equal(files.filter(f => f.startsWith('20261220230000_')).length, 1)
  assert.equal(mig.trim(), 'alter table relay.nodes drop column if exists roster_bell_at;')
  assert.equal(down.trim(), 'alter table relay.nodes add column if not exists roster_bell_at timestamptz;')
})

test('整條鏈：欄位拿掉、沒有函式再提到它、名單回報與補敲照常、重跑不出錯', { skip }, async () => {
  const db = await full()
  assert.deepEqual(await column(db), [])
  assert.deepEqual(await mentions(db), [])
  assert.equal((await roster(db, 'idle')).changed, true)
  assert.equal((await roster(db, 'busy')).changed, true)
  await rpc(db, 'asn_relay_roster_bell_flush', { p_node: PC })
  await db.exec(mig)
  assert.deepEqual(await column(db), [])
})

test('照倒序回復：先回這支，再回名單鈴兩支，名單回報照常', { skip }, async () => {
  const db = await full()
  await db.exec(down)
  assert.deepEqual(await column(db), [{ data_type: 'timestamp with time zone' }])
  await db.exec(splitDown)
  await db.exec(mergeDown)
  assert.equal((await roster(db, 'idle')).changed, true)
})

test('沒先回這支就直接回名單鈴兩支：回復檔自己把欄位加回，名單回報不會壞', { skip }, async () => {
  const db = await full()
  await db.exec(splitDown)
  await db.exec(mergeDown)
  assert.deepEqual(await column(db), [{ data_type: 'timestamp with time zone' }])
  assert.equal((await roster(db, 'idle')).changed, true)
  assert.equal((await db.query(`select roster_bell_at is not null ok from relay.nodes where id = $1`, [PC])).rows[0].ok, true)
})
