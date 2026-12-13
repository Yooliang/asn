import { closeAtEnd } from './_pglite_close.mjs'
import { boot, files, read, skip, T1, PC, PC2, OTHER } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261216010000_device_versions.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)

test('#3882 靜態：offline 不刪列、名單多帶 asn_last 與 min_supported、權限只給 service_role', () => {
  assert.equal(files.filter(f => f.startsWith('20261216010000_')).length, 1)
  assert.doesNotMatch(mig, /delete from relay\.asn_presence/)
  assert.match(mig, /'asn_last'/)
  assert.match(mig, /'min_supported'/)
  assert.match(mig, /interval '14 days'/)
  assert.match(down, /delete from relay\.asn_presence where node = p_node and window_name = v_window/)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated|public)/)
    assert.match(sql, /grant execute on function public\.asn_relay_list\(uuid, boolean\) to service_role;/)
    assert.match(sql, /grant execute on function public\.asn_relay_asn_presence_set\(text, text, text, text, text, boolean\) to service_role;/)
  }
})

const setPresence = (db, node, win, version, status) =>
  db.query(`select public.asn_relay_asn_presence_set($1, $2, $3, $4, null) r`, [node, win, version, status])
const member = async (db, id) => (await db.query(`select public.asn_relay_list($1::uuid) r`, [T1])).rows[0].r.find(m => m.id === id)
const age = (db, node, win, interval) =>
  db.query(`update relay.asn_presence set updated_at = now() - $3::interval where node = $1 and window_name = $2`, [node, win, interval])

test('#3882 實跑：offline 不刪列、版本更新但回報時間不動，名單 asn 不帶、asn_last 帶最後版本', { skip }, async () => {
  const db = await boot(f => f <= F)
  await setPresence(db, PC, '工作機', '0.3.20', 'online')
  await age(db, PC, '工作機', '2 days')
  await setPresence(db, PC, '工作機', '0.3.21', 'offline')
  const kept = (await db.query(`select version, updated_at < now() - interval '1 day' as old from relay.asn_presence where node = $1`, [PC])).rows
  assert.equal(kept.length, 1)
  assert.equal(kept[0].version, '0.3.21')
  assert.equal(kept[0].old, true)
  const m = await member(db, PC)
  assert.deepEqual(m.asn, [])
  assert.equal(m.asn_last.version, '0.3.21')
  assert.ok(m.asn_last.updated_at)
})

test('#3882 實跑：min_supported 只算近 14 天、每台取最新一列、別租戶不算、沒回報的台是 null 的 asn_last', { skip }, async () => {
  const db = await boot(f => f <= F)
  await setPresence(db, PC, '舊視窗', '0.3.9', 'online')
  await age(db, PC, '舊視窗', '13 days')
  await setPresence(db, PC, '工作機', '0.3.25', 'online')
  await setPresence(db, PC2, '筆電', '0.3.18', 'online')
  await age(db, PC2, '筆電', '10 days')
  await setPresence(db, OTHER, '別台', '0.3.1', 'online')
  const pc = await member(db, PC)
  const pc2 = await member(db, PC2)
  assert.equal(pc.min_supported, '0.3.18')
  assert.equal(pc2.min_supported, '0.3.18')
  await age(db, PC2, '筆電', '15 days')
  assert.equal((await member(db, PC)).min_supported, '0.3.25')
  assert.equal(pc2.asn_last.version, '0.3.18')
  await age(db, PC, '工作機', '15 days')
  await age(db, PC, '舊視窗', '16 days')
  const later = await member(db, PC)
  assert.equal(later.min_supported, null)
  assert.equal(later.asn_last.version, '0.3.25')
})

test('#3882 實跑：套回復檔後 offline 又刪列、名單沒有新欄位', { skip }, async () => {
  const db = await boot(f => f <= F)
  await setPresence(db, PC, '工作機', '0.3.20', 'online')
  await db.exec(down)
  await setPresence(db, PC, '工作機', '0.3.20', 'offline')
  const kept = (await db.query(`select count(*)::int c from relay.asn_presence where node = $1`, [PC])).rows[0].c
  assert.equal(kept, 0)
  const m = await member(db, PC)
  assert.equal('asn_last' in m, false)
  assert.equal('min_supported' in m, false)
})
