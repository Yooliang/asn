import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261222140000_view_can_post.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const NAME = 'public.asn_relay_room_post'
const CUT = "  if exists (select 1 from relay.room_members rm where rm.room_id = p_room and rm.member = v_key and rm.perm = 'view') then\n    return jsonb_build_object('error', 'view_only');\n  end if;\n"
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const lastDefiner = name => files.filter(f => f < F && new RegExp(`create or replace function\\s+${name.replace('.', '\\.')}\\s*\\(`, 'i').test(readMigration(f))).at(-1)

test('#5967 靜態：以最後一版為底，只拿掉「只看回 view_only」那三行；回復檔換回上一版；帶 AI 進群的只看檢查不動', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const prevFile = lastDefiner(NAME)
  assert.equal(prevFile, '20261221930000_room_member_perm_read.sql')
  const prev = fnOf(readMigration(prevFile), NAME)
  assert.equal(prev.split(CUT).length, 2, '上一版剛好有這一段')
  assert.equal(fnOf(mig, NAME), prev.replace(CUT, ''))
  assert.equal(fnOf(down, NAME), prev)
  assert.doesNotMatch(mig, /group_ai_add/, '帶 AI 進群的只看檢查擁有者沒定，這張不動')
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', Q2 = 'oth3c4'
const hash = s => createHash('sha256').update(s).digest('hex')

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of files.filter(f => f < F)) await db.exec(runnable(readMigration(f)))
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

async function world(sql = mig) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (sql) await db.exec(sql)
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '邀請人'), ('${T2}', '${U2}', '案主');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${Q2}', '案主的手機', 'k3', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機');
    insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now()), ('${Q2}', '助理', 'claude', now());`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  assert.ok(g.id, JSON.stringify(g))
  await rpc('asn_relay_group_invite_create', {
    p_user: U1, p_node: PHN, p_kind: 'room', p_room: g.id, p_src_node: null, p_src_agent: null, p_seed: null, p_code_hash: hash('viewer'),
    p_invitee: null, p_perm: 'view', p_ai_note: null, p_consent_version: null,
  })
  assert.ok((await rpc('asn_relay_group_invite_accept', { p_user: U2, p_node: Q2, p_code_hash: hash('viewer') })).room_id)
  const post = (body, reply = null) => reply
    ? rpc('asn_relay_room_post_reply', { p_node: Q2, p_agent: null, p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: U2, p_reply_to_seq: reply })
    : rpc('asn_relay_room_post', { p_node: Q2, p_agent: null, p_room: g.id, p_body: body, p_mentions: [], p_owner: false, p_signed_user: U2 })
  const add = () => rpc('asn_relay_group_ai_add', { p_user: U2, p_node: Q2, p_room: g.id, p_keys: [`${Q2}~助理`] })
  const perm = async () => (await db.query('select perm from relay.room_members where room_id = $1 and member = $2', [g.id, `~u:${U2}`])).rows[0].perm
  const count = async () => (await db.query("select count(*)::int n from relay.room_messages where room_id = $1 and body in ('我想說話', '回覆一下')", [g.id])).rows[0].n
  return { db, g, post, add, perm, count }
}

test('#5967 實跑：權限記成「只看」的人發言、回覆都成功；帶 AI 進群仍回 view_only', { skip }, async () => {
  const w = await world()
  assert.equal(await w.perm(), 'view', '這位是用只看的邀請加入的')
  const s = await w.post('我想說話')
  assert.ok(Number(s.seq) > 0, JSON.stringify(s))
  const r = await w.post('回覆一下', s.seq)
  assert.ok(Number(r.seq) > Number(s.seq), JSON.stringify(r))
  assert.equal(await w.count(), 2)
  assert.deepEqual(await w.add(), { error: 'view_only' })
})

test('#5967 還原驗證：沒套這張時，只看的人發言回 view_only、一則都沒寫入', { skip }, async () => {
  const w = await world('')
  assert.deepEqual(await w.post('我想說話'), { error: 'view_only' })
  assert.equal(await w.count(), 0)
})

test('#5967 回復檔實跑：套上這張再套回復檔，只看的人發言又回 view_only', { skip }, async () => {
  const w = await world(mig + '\n' + down)
  assert.deepEqual(await w.post('我想說話'), { error: 'view_only' })
  assert.equal(await w.count(), 0)
})
