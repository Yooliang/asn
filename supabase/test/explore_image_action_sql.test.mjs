import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { itemProblems } from '../../app/ui/lib/explore/explore-content.mjs'

closeAtEnd()
const F = '20261225162000_explore_image_action.sql'
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = '11111111-1111-4111-8111-111111111111', OPS = '22222222-2222-4222-8222-222222222222'
const ID = '0123456789abcdef01234567'
const ARGS = { name: ID + '.webp', small_name: ID + '-s.webp', width: 1200, height: 800, bytes: 9, small_bytes: 3 }

async function boot() {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of migrationFiles().filter(x => x <= F)) await db.exec(runnable(readMigration(f)))
  await db.exec(`insert into auth.users(id, email) values ('${OWNER}', 'a@x.y'), ('${OPS}', 'b@x.y'); insert into relay.console_roles(user_id, role) values ('${OWNER}', 'owner'), ('${OPS}', 'ops')`)
  const add = async (args, user = OWNER) => (await db.query('select public.asn_relay_console($1, $2, $3) r', [user, 'explore_image_add', JSON.stringify(args)])).rows[0].r
  const logs = async () => (await db.query('select target, before, after from relay.console_log')).rows
  return { db, add, logs }
}

test('#7398 傳一張圖：回內容檔收得下的路徑，留一筆紀錄；檔名不對的不收', { skip }, async () => {
  const { add, logs } = await boot()
  const r = await add(ARGS)
  assert.deepEqual(r, { ok: true, result: { image: `/explore/img/${ID}.webp`, small: `/explore/img/${ID}-s.webp`, width: 1200, height: 800 } })
  for (const image of [r.result.image, r.result.small]) assert.ok(!itemProblems('ads', { image }, {}).join().includes('image'), image)
  assert.deepEqual(await logs(), [{ target: `image/${ID}.webp`, before: null, after: { width: 1200, height: 800, bytes: 9, small_bytes: 3 } }])
  for (const bad of [{}, { name: '../x.webp' }, { ...ARGS, name: ID + '.svg' }, { ...ARGS, small_name: 'other-s.webp' }]) assert.deepEqual(await add(bad), { error: 'bad_request' })
  assert.deepEqual(await add(ARGS, OPS), { error: 'no_permission' })
  assert.equal((await logs()).length, 1)
})

test('#7398 退回：動作拿掉，紀錄留著', { skip }, async () => {
  const { db, add, logs } = await boot()
  await add(ARGS)
  await db.exec(down)
  assert.deepEqual(await add(ARGS), { error: 'no_permission' })
  assert.equal((await logs()).length, 1)
})
