import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'
import { skip, world, phone, guest, post, U1, U2 } from './_retry_world.mjs'

closeAtEnd()
const MIG = '20261228685100_line_push_active.sql'
const mig = readMigration(MIG), down = readMigration(`../rollback/${MIG.replace('.sql', '_down.sql')}`)
const FN = 'public.asn_relay_line_push_claim'
const LINE = { [U1]: 'U' + '1'.repeat(32), [U2]: 'U' + '2'.repeat(32) }

test('#8685 靜態：只換這一支、只授權 service_role；回復檔只少停用那一行', () => {
  for (const sql of [mig, down]) {
    assert.deepEqual([...sql.matchAll(/create or replace function (\S+?)\(/g)].map(m => m[1]), [FN])
    assert.ok(sql.includes(`revoke all on function ${FN}(text, bigint, integer) from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${FN}(text, bigint, integer) to service_role;`))
    assert.doesNotMatch(sql, /--|delete from|alter table|create table/)
  }
  const kept = down.split('\n')
  assert.deepEqual(mig.split('\n').filter(l => !kept.includes(l)).map(l => l.trim()), ["and not exists (select 1 from relay.tenants me where me.owner_user = u.user_id and me.status <> 'active')"])
})

async function boot() {
  const w = await world()
  for (const [u, line] of Object.entries(LINE)) await w.db.query(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ($1, $2, $3)`, [line, u, `${line}@line.invalid`])
  const status = (u, s) => w.db.query('update relay.tenants set status = $2 where owner_user = $1', [u, s])
  const pushed = async (who, body) => {
    const r = await w.call('room_post', post(who, { room: w.room, body }))
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.sent.filter(x => x.to.includes('api.line.me')).map(x => JSON.parse(x.body).to)
  }
  const logged = async () => (await w.db.query('select count(*)::int n from relay.line_push_log')).rows[0].n
  return { ...w, status, pushed, logged }
}

test('#8685 停用的帳號不推 LINE、不佔每日次數；恢復後下一則照推', { skip }, async () => {
  const w = await boot()
  for (const off of ['suspended', 'deleting']) {
    const had = await w.logged()
    await w.status(U2, off)
    assert.deepEqual([await w.pushed(phone, `他 ${off}`), await w.logged() - had], [[], 0], off)
  }
  await w.status(U2, 'active')
  assert.deepEqual(await w.pushed(phone, '恢復了'), [LINE[U2]])
})

test('#8685 群組主人停用：不推給他，也不影響別的成員', { skip }, async () => {
  const w = await boot()
  await w.status(U1, 'suspended')
  assert.deepEqual(await w.pushed(guest, '主人停用了'), [])
  await w.status(U1, 'active')
  assert.deepEqual(await w.pushed(guest, '主人回來了'), [LINE[U1]])
})

test('#8685 重跑兩次一樣，回復後回到上一版', { skip }, async () => {
  const w = await boot()
  await w.db.exec(runnable(mig))
  await w.status(U2, 'suspended')
  assert.deepEqual(await w.pushed(phone, '一'), [])
  await w.db.exec(runnable(down))
  assert.deepEqual(await w.pushed(phone, '二'), [LINE[U2]])
})
