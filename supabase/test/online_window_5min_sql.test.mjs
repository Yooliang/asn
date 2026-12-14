import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const mig = rd('../migrations/20261215070000_online_window_5min.sql')
const down = rd('../rollback/20261215070000_online_window_5min_down.sql')
const files = fs.readdirSync(new URL('../migrations/', import.meta.url))

test('靜態：在線門檻 5 分鐘、回復 3 分鐘、版本號沒撞、授權不變', () => {
  assert.equal(files.filter(f => f.startsWith('20261215070000_')).length, 1)
  assert.match(mig, /select interval '5 minutes'/)
  assert.doesNotMatch(mig, /interval '3 minutes'/)
  assert.match(down, /select interval '3 minutes'/)
  for (const sql of [mig, down]) {
    assert.match(sql, /revoke all on function relay\.online_window\(\) from public, anon, authenticated;/)
    assert.match(sql, /grant execute on function relay\.online_window\(\) to service_role;/)
  }
})

test('實跑：4 分鐘前在線、6 分鐘前離線；回復後 4 分鐘前離線', async t => {
  let PGlite
  try { ({ PGlite } = await import('@electric-sql/pglite')) } catch { t.skip('pglite 未裝'); return }
  const db = new PGlite()
  await db.exec(`create schema relay; create role service_role; create role anon; create role authenticated;`)
  await db.exec(mig)
  const q = async sql => (await db.query(sql)).rows[0].v
  assert.equal(await q(`select now() - interval '4 minutes' > now() - relay.online_window() as v`), true)
  assert.equal(await q(`select now() - interval '6 minutes' > now() - relay.online_window() as v`), false)
  await db.exec(down)
  assert.equal(await q(`select now() - interval '4 minutes' > now() - relay.online_window() as v`), false)
  await db.close()
})
