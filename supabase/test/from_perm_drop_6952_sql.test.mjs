import { track, closeAtEnd, fastPGlite, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261231045500_from_perm_drop_6952.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const files = migrationFiles()
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}
const lastDefiner = name => files.filter(f => f < F && readMigration(f).toLowerCase().includes(`create or replace function ${name}(`)).at(-1)

test('#6952 靜態：三支函式以最後一版為底、只拿掉級別那幾處；回復檔換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const readerPrev = fnOf(readMigration(lastDefiner('relay.room_reader_perm')), 'relay.room_reader_perm')
  assert.equal(fnOf(mig, 'relay.room_reader_perm'),
    readerPrev.replace('(p_room text, p_from text, p_perm text, p_reader_node text)', '(p_room text, p_from text, p_reader_node text)'))
  assert.equal(fnOf(down, 'relay.room_reader_perm'), readerPrev)
  const groupPrev = fnOf(readMigration(lastDefiner('public.asn_relay_group_read')), 'public.asn_relay_group_read')
  assert.equal(fnOf(mig, 'public.asn_relay_group_read'),
    groupPrev.replace('relay.room_reader_perm(p_room, s.from_member, s.from_perm, p_node)', 'relay.room_reader_perm(p_room, s.from_member, p_node)'))
  assert.equal(fnOf(down, 'public.asn_relay_group_read'), groupPrev)
  const viewPrev = fnOf(readMigration(lastDefiner('relay.room_members_view')), 'relay.room_members_view')
  assert.equal(fnOf(down, 'relay.room_members_view'), viewPrev)
  assert.doesNotMatch(fnOf(mig, 'relay.room_members_view'), /room_perm/)
  assert.ok(mig.includes('drop function if exists relay.room_reader_perm(text, text, text, text);'))
  assert.ok(mig.includes('revoke all on function relay.room_reader_perm(text, text, text) from public, anon, authenticated;'))
  assert.ok(mig.includes('alter table relay.room_messages drop constraint if exists room_messages_from_perm_check;'))
  assert.ok(mig.includes('alter table relay.room_messages drop column if exists from_perm;'))
  assert.ok(mig.indexOf('drop column') > mig.indexOf('create or replace function public.asn_relay_group_read'), '先換函式、最後刪欄位')
  assert.ok(down.includes('alter table relay.room_messages add column if not exists from_perm text;'))
  assert.ok(down.includes('drop function if exists relay.room_reader_perm(text, text, text);'))
  for (const sql of [mig, down]) { assert.match(sql, /^begin;\n\nset local lock_timeout = '5s';\n\n/, 'lock_timeout 須在 begin 後、第一句 DDL 前'); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222', U3 = '33333333-3333-3333-3333-333333333333'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002', T3 = 'aaaaaaaa-0000-0000-0000-000000000003'
const P1 = 'phn7a1', W1 = 'wrk9b2', R3 = 'thr5d6', M2 = 'mei4e5'
const AI = `${W1}~網站夥伴`, AI3 = `${R3}~路人AI`
const PID = 'p_' + '1'.repeat(20), PID3 = 'p_' + '3'.repeat(20)
const MEI = `~u:${U2}`

async function world() {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...files.filter(f => f < F).map(f => runnable(readMigration(f)))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y'), ('${U3}', 'c@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '小明'), ('${T2}', '${U2}', '小美'), ('${T3}', '${U3}', '阿凱');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine) values
      ('${P1}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機'),
      ('${W1}', '工作機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機'),
      ('${M2}', '小美的手機', 'k5', 'bell-m2', 'member', '${T2}', '${U2}', 'active', '手機'),
      ('${R3}', '阿凱的電腦', 'k4', 'bell-r3', 'member', '${T3}', '${U3}', 'active', '電腦');
    insert into relay.roster(node, name, engine) values ('${W1}', '網站夥伴', 'claude'), ('${R3}', '路人AI', 'claude');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${PID}', '${T1}', '${W1}', '網站夥伴'), ('${PID3}', '${T3}', '${R3}', '路人AI');`)
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
  }
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: P1, p_name: '網站改版', p_ai: [AI] })
  assert.ok(g.id, JSON.stringify(g))
  await db.query(`insert into relay.room_members(room_id, member, role, joined_via, perm, ai_note, invited_by, consent_at, consent_by, consent_version)
    values ($1, $2, 'member', 'manual', 'ask', '案主', $3, now(), $4, '2993-v9'), ($1, $5, 'member', 'manual', null, null, null, null, null, null)`, [g.id, MEI, U1, U2, AI3])
  const say = async (body, mentions = [AI]) => {
    const r = await rpc('asn_relay_room_post', { p_node: M2, p_agent: null, p_room: g.id, p_body: body, p_mentions: mentions, p_owner: false, p_signed_user: U2 })
    assert.ok(Number(r.seq) > 0, JSON.stringify(r))
    return Number(r.seq)
  }
  const read = (node, agent) => rpc('asn_relay_group_read', {
    p_node: node, p_agent: agent, p_room: g.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: null,
  })
  const members = () => rpc('asn_relay_group_members', { p_node: P1, p_agent: null, p_room: g.id, p_owner: false, p_signed_user: U1 })
  const of = (r, seq) => r.messages.find(m => Number(m.seq) === seq)
  const column = async () => (await db.query(
    `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'room_messages' and column_name = 'from_perm'`)).rows[0].c
  const readerArgs = async () => (await db.query(
    `select pg_get_function_identity_arguments(p.oid) a from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'relay' and p.proname = 'room_reader_perm' order by a`)).rows.map(r => r.a)
  return { db, g, say, read, members, of, column, readerArgs }
}

test('#6952 實跑：欄位與檢查條件刪掉、只剩三參數那支，讀群組與成員清單回應不變（只少 room_perm）', { skip }, async () => {
  await useThenClose(await world(), async w => {
    const s = await w.say('首頁主視覺是哪一張？')
    await w.db.query("update relay.room_messages set from_perm = 'ask' where room_id = $1 and seq = $2", [w.g.id, s])
    const before = await w.read(W1, '網站夥伴')
    assert.equal(w.of(before, s).from_note, '案主')
    assert.equal(w.of(before, s).card_state, 'ask')
    const memBefore = await w.members()
    assert.ok(memBefore.members.filter(m => m.member_kind === 'ai').every(m => 'room_perm' in m))
    await w.db.exec(mig)
    assert.equal(await w.column(), 0)
    assert.equal((await w.db.query(
      `select count(*)::int c from pg_constraint where conname = 'room_messages_from_perm_check'`)).rows[0].c, 0)
    assert.deepEqual(await w.readerArgs(), ['p_room text, p_from text, p_reader_node text'])
    for (const role of ['anon', 'authenticated'])
      assert.equal((await w.db.query(`select has_function_privilege($1, 'relay.room_reader_perm(text, text, text)', 'execute') v`, [role])).rows[0].v, false, role)
    assert.deepEqual(await w.read(W1, '網站夥伴'), before)
    const other = await w.read(R3, '路人AI')
    assert.equal('from_note' in w.of(other, s), false)
    const memAfter = await w.members()
    const strip = ms => ms.map(({ room_perm, ...rest }) => rest)
    assert.deepEqual(strip(memAfter.members), strip(memBefore.members))
    assert.ok(memAfter.members.every(m => !('room_perm' in m)))
  })
})

test('#6952 還原驗證：拿掉刪欄位、漏刪四參數那支、拿掉邀請人判斷，各自打紅對應斷言', { skip }, async () => {
  const variants = [
    ['alter table relay.room_messages drop column if exists from_perm;\n', async w => assert.equal(await w.column(), 1)],
    ['drop function if exists relay.room_reader_perm(text, text, text, text);\n', async w => assert.equal((await w.readerArgs()).length, 2)],
    [' and public.asn_user_owns_node(m.invited_by, p_reader_node)', async w => {
      const s = await w.say('首頁主視覺是哪一張？')
      assert.equal(w.of(await w.read(R3, '路人AI'), s).from_note, '案主')
    }],
  ]
  for (const [cut, check] of variants) {
    assert.equal(mig.split(cut).length, 2, cut)
    await useThenClose(await world(), async w => { await w.db.exec(mig.replace(cut, '')); await check(w) })
  }
})

test('#6952 回復檔：套完再回復，欄位與四參數那支回來，寄訊息、讀群組、讀成員清單都不報錯', { skip }, async () => {
  await useThenClose(await world(), async w => {
    await w.db.exec(mig)
    await w.db.exec(down)
    assert.equal(await w.column(), 1)
    assert.deepEqual(await w.readerArgs(), ['p_room text, p_from text, p_perm text, p_reader_node text'])
    const s = await w.say('回復後')
    const r = await w.read(W1, '網站夥伴')
    assert.equal(w.of(r, s).from_note, '案主')
    assert.ok((await w.members()).members.filter(m => m.member_kind === 'ai').every(m => 'room_perm' in m))
  })
})
