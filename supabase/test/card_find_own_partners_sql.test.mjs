import { closeAtEnd, fastPGlite, keepUntilEnd } from './_pglite_close.mjs'
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()

const F = '20261224487000_card_find_own_partners_first.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T = n => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`
const P = n => `p_${String(n).padStart(20, '0')}`
const OTHERS = 40
const MINE = 3

const SEED = `
  insert into auth.users(id, email) select ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'u' || i || '@x.y' from generate_series(1, ${OTHERS}) i;
  insert into relay.tenants(id, owner_user, owner_name) select ('aaaaaaaa-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, ('00000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
    case i when 1 then '小明' when 2 then '小美' when 3 then '小華' else '別人' || i end from generate_series(1, ${OTHERS}) i;
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine)
    select 'n' || i, '電腦' || i, 'k' || i, 'b' || i, 'member', t.id, t.owner_user, 'active', '電腦' from generate_series(1, ${OTHERS}) i join relay.tenants t on t.owner_name = case i when 1 then '小明' when 2 then '小美' when 3 then '小華' else '別人' || i end;
  insert into relay.partners(partner_id, tenant_id, node, current_name)
    select 'p_' || lpad((i * 10 + a)::text, 20, '0'), n.tenant_id, n.id, '夥伴' || a from generate_series(1, ${OTHERS}) i join relay.nodes n on n.id = 'n' || i, generate_series(1, ${MINE}) a;
  insert into relay.rooms(id, name, created_by, tenant_id, created_by_user) values ('r1', '改版', 'n1', '${T(1)}', '${U(1)}');
  insert into relay.room_members(room_id, member, role, user_id) values ('r1', '~u:${U(1)}', 'owner', '${U(1)}'), ('r1', '~u:${U(2)}', 'member', '${U(2)}'), ('r1', '~u:${U(3)}', 'member', '${U(3)}');
  insert into relay.room_members(room_id, member, role, partner_id) values ('r1', 'n1~夥伴1', 'member', '${P(11)}'), ('r1', 'n1~夥伴2', 'member', '${P(12)}');
  analyze;`

let db = null
before(async () => {
  if (skip) return
  db = keepUntilEnd(new PGlite())
  for (const sql of [SUPABASE_STUBS, ...migrationFiles().filter(f => f < F).map(f => runnable(readMigration(f))), SEED]) await db.exec(sql)
})

const find = async (q, user = 1) => (await db.query('select public.asn_relay_group_card_find($1, $2, $3) r', [U(user), `n${user}`, q])).rows[0].r
const asked = async () => (await db.query("select coalesce(sum(calls), 0)::int n from pg_stat_xact_user_functions where funcname = 'card_grant_room'")).rows[0].n
async function counted(q) {
  await db.exec("begin; set local track_functions = 'all'")
  try {
    const from = await asked()
    const { people } = await find(q)
    return { people, calls: await asked() - from }
  } finally { await db.exec('rollback') }
}

test('#7447 補卡找人只查自己的夥伴：查幾次只看找到幾個人、自己有幾位夥伴，不看全站有多少；回的內容跟改之前一字不差', { skip }, async () => {
  const old = await counted('小')
  assert.deepEqual(old.people.map(p => [p.name, p.cards.map(c => c.partner_id)]), [['小美', [P(11), P(12)]], ['小華', [P(11), P(12)]]])
  await db.exec(mig)
  const now = await counted('小')
  assert.deepEqual(now.people, old.people)
  assert.equal(now.calls, old.people.length * MINE)
  assert.deepEqual(await find('不存在'), { people: [] })
  assert.deepEqual(await find('小', 4), { people: [] })
})

test('#7447 每次請求認金鑰走索引：現在的金鑰與剛換掉的那把都有', { skip }, async () => {
  await db.exec(mig)
  await db.exec('begin; set local enable_seqscan = off')
  try {
    const plan = (await db.query("explain select 1 from relay.nodes n where n.key_hash = 'k1' or (n.prev_key_hash = 'k1' and n.prev_key_until > now())")).rows.map(r => r['QUERY PLAN']).join('\n')
    assert.match(plan, /nodes_key_hash_key/)
    assert.match(plan, /nodes_prev_key_hash_idx/)
  } finally { await db.exec('rollback') }
})

test('#7447 回復檔換回原本的寫法、拿掉索引，內容照樣一樣；新舊都只給 service_role', { skip }, async () => {
  await db.exec(mig)
  const now = await find('小')
  await db.exec(down)
  assert.deepEqual(await find('小'), now)
  assert.equal((await db.query("select count(*)::int n from pg_indexes where indexname = 'nodes_prev_key_hash_idx'")).rows[0].n, 0)
  for (const sql of [mig, down]) {
    assert.ok(sql.includes('revoke all on function public.asn_relay_group_card_find(uuid, text, text) from public, anon, authenticated;'))
    assert.ok(sql.includes('grant execute on function public.asn_relay_group_card_find(uuid, text, text) to service_role;'))
  }
})
