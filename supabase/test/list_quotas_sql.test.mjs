import { closeAtEnd } from './_pglite_close.mjs'
import { OTHER, P, PC, PC2, S, T1, T2, U1, U2, boot, one, read, rows, skip } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()
const F = '20261228160000_list_quotas.sql'
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const A = P(1), B = P(2), C = P(3), OLD = P(4), X = P(9)
const iso = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
const quotas = (db, node = PC) => one(db, 'public.asn_relay_partner_quotas($1)', [node])

async function world() {
  const db = await boot(() => true)
  await db.exec(`
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values
      ('${A}', '${T1}', '${PC}', '小甲', '${S(1)}', 'claude'), ('${B}', '${T1}', '${PC2}', '小乙', '${S(2)}', 'codex'), ('${C}', '${T1}', '${PC2}', '小丙', '${S(3)}', 'pi'),
      ('${OLD}', '${T1}', '${PC}', '很久以前', '${S(4)}', 'claude'), ('${X}', '${T2}', '${OTHER}', '外人', '${S(9)}', 'claude');
    update relay.partners set updated_at = now() - interval '60 days', last_active_at = now() - interval '60 days' where partner_id = '${OLD}';
    insert into relay.asn_accounts(node, accounts) values ('${PC}', '[{"vendor":"claude","email":"a@x.tw","current":true}]'), ('${PC2}', '[{"vendor":"codex","email":"b@x.tw","current":true}]'), ('${OTHER}', '[{"vendor":"claude","email":"c@x.tw","current":true}]');`)
  for (const [user, vendor, account, left] of [[U1, 'claude', 'a@x.tw', 0], [U1, 'codex', 'b@x.tw', 60], [U2, 'claude', 'c@x.tw', 50]])
    await db.query('insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ($1, $2, $3, $4::jsonb)', [user, vendor, account, JSON.stringify([{ name: 'five_hour', left_pct: left, read_at: iso(Date.now()), resets_at: iso(Date.now() + 7_200_000) }])])
  return db
}

test('#1917 名單的額度：同一個主人的每一位都有，和單查那支的答案一字不差', { skip }, async () => {
  const db = await world()
  const got = await quotas(db)
  assert.deepEqual(Object.keys(got).sort(), [A, B, C].sort(), '別的主人、三十天沒動靜的都不在裡面')
  assert.deepEqual([A, B, C].map(p => got[p].quota.state), ['exhausted', 'ok', 'unknown'])
  for (const p of [A, B, C]) assert.deepEqual(got[p].quota, await one(db, 'public.asn_relay_partner_quota_for($1, $2)', [PC, p]))
  assert.deepEqual(await quotas(db, PC2), got)
  assert.deepEqual(Object.keys(await quotas(db, OTHER)), [X])
})

test('#1917 名單的額度：認不得的、停用的設備什麼都拿不到', { skip }, async () => {
  const db = await world()
  assert.deepEqual(await quotas(db, 'no-such'), {})
  await db.exec(`update relay.nodes set status = 'revoked' where id = '${PC}'`)
  assert.deepEqual(await quotas(db), {})
})

test('#1917 名單的額度：只有後台能叫；退得乾淨，再套一次也行', { skip }, async () => {
  const db = await world()
  const can = role => one(db, `has_function_privilege('${role}', 'public.asn_relay_partner_quotas(text)', 'execute')`, [])
  assert.deepEqual([await can('anon'), await can('authenticated'), await can('service_role')], [false, false, true])
  await db.exec(down)
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname = 'asn_relay_partner_quotas'`, []))[0].c, 0)
  await db.exec('alter default privileges in schema public grant execute on functions to anon, authenticated')
  await db.exec(read(F))
  assert.equal((await quotas(db))[A].quota.state, 'exhausted')
  assert.deepEqual([await can('anon'), await can('authenticated'), await can('service_role')], [false, false, true])
})
