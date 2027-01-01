import { closeAtEnd } from './_pglite_close.mjs'
import { P, PC, S, T1, boot, one, read, rows, skip } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { COMPACT_KINDS } from '../functions/_shared/mux_down_notice.ts'

closeAtEnd()
const F = '20261228170000_compact_notice_no_balance.sql'
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const SIG = 'public.asn_relay_compact_notice(text,text,integer,text,text,integer,text,integer)'
const def = async db => (await rows(db, `select pg_get_functiondef('${SIG}'::regprocedure) d`, []))[0].d
const notice = (db, kind) => one(db, 'public.asn_relay_compact_notice($1, $2, 3, $3, null, null, $4, 2)', [PC, '小派', kind, P(1)])

async function world(only = () => true) {
  const db = await boot(only)
  await db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values ('${P(1)}', '${T1}', '${PC}', '小派', '${S(1)}', 'pi')`)
  return db
}

test('#1917 用錢算的帳號餘額用完：信裡講餘額用完、儲值後怎麼做，不說讀不到額度', { skip }, async () => {
  const db = await world()
  assert.equal((await notice(db, 'remind_no_balance')).notify, 'sent')
  const [{ body }] = await rows(db, `select body from relay.messages where body like '%壓縮 3 次%' order by created_at desc limit 1`, [])
  assert.match(body, /壓縮 3 次，請交接\n「小派」這次開窗後已壓縮 3 次，帳戶的餘額用完了，沒有自動交接。\n/)
  assert.match(body, /\n儲值後，到 設定 → 設備 → .+ → 工作管理員，按「交接」。/)
  assert.doesNotMatch(body, /讀不到額度/)
})

test('#1917 後台程式認得的種類，資料庫都收', { skip }, async () => {
  const db = await world()
  for (const kind of COMPACT_KINDS.filter(k => k !== 'remind_quota')) assert.equal((await notice(db, kind)).error, undefined, kind)
  assert.equal((await notice(db, 'remind_nope')).error, 'bad_request')
})

test('#1917 退得乾淨、重複套不會壞，權限不變', { skip }, async () => {
  const before = await boot(f => f < F)
  const db = await world(f => f <= F)
  const now = await def(db)
  await db.exec(read(F))
  assert.equal(await def(db), now)
  await db.exec(down)
  assert.equal(await def(db), await def(before))
  await db.exec(down)
  assert.equal((await notice(db, 'remind_no_balance')).error, 'bad_request')
  await db.exec(read(F))
  assert.equal(await def(db), now)
  const can = role => one(db, `has_function_privilege('${role}', '${SIG}', 'execute')`, [])
  assert.deepEqual([await can('anon'), await can('authenticated'), await can('service_role')], [false, false, true])
})
