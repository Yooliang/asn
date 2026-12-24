import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SNAPSHOT_SQL, SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224010000_dm_room_schema.sql'
const IDX = '20261224010100_room_messages_client_uidx.sql'
const downOf = f => readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`)
const mig = readMigration(F)
const down = downOf(F)
const before = migrationFiles().filter(f => f < F)
const GROUP_ONLY = {
  'relay.room_is_member': [[" and r.kind = 'group'", '']],
  'relay.room_human_member': [[" and r.kind = 'group'", '']],
  'relay.room_in_tenant': [["r.kind = 'group' and ", '']],
  'relay.room_host': [[" and r.kind = 'group'", '']],
  'relay.group_limit_hit': [[" and r.kind = 'group'", ''], [" and r.kind = 'group'", '']],
  'relay.report_can_read': [[" and r.kind = 'group'", '']],
  'public.asn_relay_attach_access': [["\n     and exists (select 1 from relay.rooms g where g.id = a.room_id and g.kind = 'group')", '']],
  'public.asn_relay_group_list': [[" and r.kind = 'group'", ''], [" and r.kind = 'group'", '']],
}
const bare = sql => sql.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')
const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', i)
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const lastDefiner = name => before.filter(f => readMigration(f).toLowerCase().includes(`create or replace function ${name}(`)).at(-1)

test('#3069 靜態：八支函式以最後一版為底，只多「只看群組」的條件；回復檔換回上一版', () => {
  for (const [name, cuts] of Object.entries(GROUP_ONLY)) {
    const prev = bare(fnOf(readMigration(lastDefiner(name)), name))
    let now = fnOf(mig, name)
    for (const [a, b] of cuts) { assert.ok(now.includes(a), `${name} 要有只看群組的條件`); now = now.replace(a, b) }
    assert.equal(now, prev, name)
    assert.equal(fnOf(down, name), prev, `${name} 回復檔`)
  }
})

test('#3069 靜態：會自動部署，所以不含刪資料、鎖等太久就放棄、訊息表的約束不邊鎖邊掃、索引不擋寫入', () => {
  for (const f of [F, IDX]) assert.deepEqual(destructiveParts(readMigration(f)), [], f)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;\n\nset local lock_timeout = '5s';$/m)
    assert.match(sql, /room_messages_sys_topic_check check [^\n]*not valid/)
    assert.ok(sql.indexOf('validate constraint room_messages_sys_topic_check') > sql.indexOf('\ncommit;'))
    assert.doesNotMatch(sql, /--/)
  }
  assert.match(mig, /on relay\.rooms \(pair_a, pair_b\) where kind = 'pair'/)
  assert.doesNotMatch(mig, /index [^;]*on relay\.room_messages/)
  assert.match(readMigration(IDX), /^create unique index concurrently room_messages_from_client_uidx [^;]+;\n$/)
  assert.match(downOf(IDX), /^drop index concurrently if exists relay\.room_messages_from_client_uidx;\n$/)
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
const PHN = 'phn7a1', W1 = 'wrk9b2', W2 = 'wrk9b3', Q2 = 'oth3c4'
const P1 = 'p_00000000000000000001', P2 = 'p_00000000000000000002'
const ME = `u:${U1}`, AI1 = `p:${P1}`, AI2 = `p:${P2}`

let base
const baseDump = () => base ??= (async () => {
  const db = new PGlite()
  try {
    await db.exec(SUPABASE_STUBS)
    for (const f of before) await db.exec(runnable(readMigration(f)))
    await db.exec(`
      insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
      insert into relay.tenants(id, owner_user, owner_name, features) values ('${T1}', '${U1}', '甲', '{"ai_wake_limit": 7}'), ('${T2}', '${U2}', '乙', '{}');
      insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
        ('${PHN}', '手機', 'k1', 'bell-p1', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
        ('${W1}', '家用機', 'k2', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機', 'linux'),
        ('${W2}', '辦公機', 'k3', 'bell-w2', 'member', '${T1}', '${U1}', 'active', '工作機', 'linux'),
        ('${Q2}', '乙的手機', 'k4', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機', 'android');
      insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P1}', '${T1}', '${W1}', 'p01'), ('${P2}', '${T1}', '${W2}', 'p02');
      insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now()), ('${W2}', 'p02', 'claude', now());`)
    return await db.dumpDataDir('none')
  } finally { await db.close() }
})()

const rpcOf = db => async (fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const one = async (db, sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0]
async function open(apply = true) {
  const db = track(new PGlite({ loadDataDir: await baseDump() }))
  if (apply) { await db.exec(mig); await db.exec(readMigration(IDX)) }
  return { db, rpc: rpcOf(db) }
}
async function addPair(db, id, a, b, { by = U1, name = '兩人對話' } = {}) {
  const [x, y] = [a, b].sort()
  await db.query(`insert into relay.rooms(id, name, created_by, tenant_id, created_by_user, kind, pair_a, pair_b, member_cap) values ($1, $2, $3, $4, $5, 'pair', $6, $7, 2)`,
    [id, name, `~u:${by}`, T1, by, x, y])
}
async function meAndAi(db) {
  await addPair(db, 'pair1', ME, AI1)
  await db.exec(`
    insert into relay.room_members(room_id, member, role, user_id, identity) values ('pair1', '~u:${U1}', 'member', '${U1}', '${ME}');
    insert into relay.room_members(room_id, member, role, identity) values ('pair1', '${W1}~p01', 'member', '${AI1}');
    select relay.room_append('pair1', '~u:${U1}', 'owner', '私下講的', '{}', 'human', false, '${U1}');`)
}
const groupViews = async rpc => {
  const g = (await rpc('asn_relay_group_list', { p_node: PHN, p_owner: false, p_signed_user: U1 }))
  const reads = []
  for (const r of g.rooms) reads.push(await rpc('asn_relay_group_read', { p_node: PHN, p_agent: null, p_room: r.id, p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: U1 }))
  return { list: g, reads }
}

test('#3069 套用前就有的群組：清單、內容與發文結果和套用前完全相同，訊息表沒有整表重寫', { skip }, async () => {
  const { db, rpc } = await open(false)
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  const post = body => rpc('asn_relay_room_post', { p_node: W1, p_agent: 'p01', p_room: g.id, p_body: body, p_mentions: [] })
  const first = await post('第一則')
  const old = await groupViews(rpc)
  assert.equal(old.list.rooms.length, 1)
  assert.ok(old.reads[0].messages.some(m => m.body === '第一則'))
  const file = () => one(db, `select array_agg(pg_relation_filenode(c) order by c) from unnest(array['relay.room_messages', 'relay.room_members', 'relay.rooms']::regclass[]) c`)
  const files = await file()
  await db.exec(mig)
  await db.exec(readMigration(IDX))
  assert.deepEqual(await file(), files, '加欄位不能整表重寫')
  assert.deepEqual(await groupViews(rpc), old)
  const second = await post('第二則')
  assert.deepEqual(second, { ...first, seq: first.seq + 1 })
  assert.deepEqual((await db.query(`select kind, pair_a, pair_b from relay.rooms`)).rows, [{ kind: 'group', pair_a: null, pair_b: null }])
  assert.equal(await one(db, `select convalidated from pg_constraint where conname = 'room_messages_sys_topic_check'`), true)
})

test('#3069 同一對只有一個對話：順序顛倒、自己對自己、格式不對、群組帶身分都擋', { skip }, async () => {
  const { db } = await open()
  await addPair(db, 'pair1', ME, AI1)
  await assert.rejects(addPair(db, 'pair2', AI1, ME), /rooms_pair_key/)
  await addPair(db, 'pair3', AI2, AI1)
  await addPair(db, 'pair4', ME, `n:${W1}`)
  const raw = (id, kind, a, b) => db.query(`insert into relay.rooms(id, name, created_by, tenant_id, kind, pair_a, pair_b) values ($1, 'x', 'x', $2, $3, $4, $5)`, [id, T1, kind, a, b])
  await assert.rejects(raw('r1', 'pair', ME, AI2), /rooms_pair_check/, '小的要放前面')
  await assert.rejects(raw('r2', 'pair', ME, ME), /rooms_pair_check/, '自己對自己')
  await assert.rejects(raw('r3', 'pair', AI2, null), /rooms_pair_check/)
  await assert.rejects(raw('r4', 'pair', `${W1}~p01`, ME), /rooms_pair_check/)
  await assert.rejects(raw('r5', 'group', AI2, ME), /rooms_pair_check/)
  await assert.rejects(raw('r6', 'chat', null, null), /rooms_kind_check/)
  await raw('r7', 'group', null, null)
  await raw('r8', 'group', null, null)
})

test('#3069 兩人對話只收唯一鍵上的那兩個身分，第三個人、沒帶身分的、同一身分第二列都進不來；群組照舊', { skip }, async () => {
  const { db, rpc } = await open()
  await meAndAi(db)
  const add = (room, member, identity) => db.query(`insert into relay.room_members(room_id, member, identity) values ($1, $2, $3)`, [room, member, identity])
  await assert.rejects(add('pair1', `~u:${U2}`, `u:${U2}`), /pair_members_only/)
  await assert.rejects(add('pair1', `${W2}~p02`, null), /pair_members_only/)
  await assert.rejects(add('pair1', `${W2}~p01`, AI1), /room_members_identity_key/)
  await assert.rejects(db.query(`update relay.room_members set identity = '${AI2}' where room_id = 'pair1' and identity = '${AI1}'`), /pair_members_only/)
  await assert.rejects(db.query(`select relay.group_add_human('pair1', '${U2}', 'member', 'invite', 0)`), /pair_members_only/)
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  await add(g.id, `${W2}~p02`, null)
  assert.equal(await one(db, `select count(*)::int from relay.room_members where room_id = $1`, [g.id]), 3)
})

test('#3069 列群組的地方看不到兩人對話：清單、離開過的、群組數上限、同群組可看回報', { skip }, async () => {
  const { db, rpc } = await open()
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  await meAndAi(db)
  const list = (node, user) => rpc('asn_relay_group_list', { p_node: node, p_owner: false, p_signed_user: user })
  assert.deepEqual((await list(PHN, U1)).rooms.map(r => r.id), [g.id])
  assert.deepEqual((await list(W1, null)).rooms.map(r => r.id), [g.id])
  await db.exec(`update relay.room_members set left_at = now() where room_id = 'pair1'`)
  assert.deepEqual((await list(PHN, U1)).left_rooms, [])
  await db.exec(`update relay.room_members set left_at = null where room_id = 'pair1'`)

  const hit = creating => one(db, `select relay.group_limit_hit('${U1}', $1)`, [creating])
  for (let i = 0; i < 60; i++) {
    await addPair(db, `many${i}`, ME, `n:many${i}`)
    await db.query(`insert into relay.room_members(room_id, member, identity) values ($1, '~u:${U1}', '${ME}')`, [`many${i}`])
  }
  assert.equal(await hit(true), false)
  assert.equal(await hit(false), false)

  const canRead = () => one(db, `select relay.report_can_read('${W1}', '${W2}', 'room')`)
  await addPair(db, 'ais', AI1, AI2)
  await db.exec(`insert into relay.room_members(room_id, member, identity) values ('ais', '${W1}~p01', '${AI1}'), ('ais', '${W2}~p02', '${AI2}')`)
  assert.equal(await canRead(), false)
  await db.query(`insert into relay.room_members(room_id, member) values ($1, '${W2}~p02')`, [g.id])
  assert.equal(await canRead(), true, '同一個群組照舊可以')
})

test('#3069 群組動作碰不到兩人對話：讀、寄、邀請、改名、退出、移除、釘選、告警都當作不是成員，附件不照群組規則放行', { skip }, async () => {
  const { db, rpc } = await open()
  await meAndAi(db)
  const read = (node, agent, user) => rpc('asn_relay_group_read', { p_node: node, p_agent: agent, p_room: 'pair1', p_since: 0, p_limit: 50, p_owner: false, p_tail: false, p_mark: false, p_signed_user: user })
  for (const who of [[PHN, null, U1], [W1, 'p01', null], [W2, 'p02', null], [Q2, null, U2]]) assert.deepEqual(await read(...who), { error: 'not_member' })
  await db.exec(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status) values ('own1', '主機', 'k9', 'bell-o1', 'owner', '${T1}', '${U1}', 'active')`)
  const mine = { p_user: U1, p_node: PHN, p_room: 'pair1' }, ai = { p_node: W1, p_agent: 'p01', p_room: 'pair1' }
  for (const [fn, args, error] of [
    ['asn_relay_room_post', { ...ai, p_body: 'x', p_mentions: [] }, 'not_member'],
    ['asn_relay_room_post_reply', { ...ai, p_body: 'x', p_mentions: [], p_reply_to_seq: 1 }, 'not_member'],
    ['asn_relay_group_members', { ...ai, p_owner: false, p_signed_user: null }, 'not_member'],
    ['asn_relay_room_pin_get', { ...ai }, 'not_member'],
    ['asn_relay_group_rename', { ...mine, p_title: '改名' }, 'not_member'],
    ['asn_relay_group_ai_add', { ...mine, p_keys: [`${W2}~p02`] }, 'not_member'],
    ['asn_relay_group_ai_remove', { ...mine, p_key: `${W1}~p01` }, 'not_member'],
    ['asn_relay_group_note_list', { ...mine }, 'not_member'],
    ['asn_relay_group_leave', { ...mine }, 'not_member'],
    ['asn_relay_room_pin_set', { p_actor: 'own1', p_room: 'pair1', p_body: 'x', p_version: 0 }, 'not_found'],
    ['asn_relay_room_remove', { p_actor: 'own1', p_room: 'pair1', p_member: `${W1}~p01` }, 'not_found'],
    ['asn_relay_system_alert', { p_node: W1, p_room: 'pair1', p_code: 'x' }, 'forbidden'],
  ]) assert.equal((await rpc(fn, args)).error, error, fn)
  assert.equal(await one(db, `select relay.room_in_tenant('pair1', '${PHN}')`), false)
  assert.equal(await one(db, `select relay.room_host('pair1')`), null)
  assert.equal(await one(db, `select count(*)::int from relay.room_messages where room_id = 'pair1'`), 1, '沒有人寫得進去')

  const AT = 'bbbbbbbb-0000-0000-0000-000000000001', AG = 'bbbbbbbb-0000-0000-0000-000000000002'
  const g = await rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`] })
  await db.query(`insert into relay.attachments(id, tenant_id, owner_node, kind, mime, name, bytes, storage_path, status, room_id, room_seq) values
    ('${AT}', '${T1}', '${PHN}', 'file', 'text/plain', 'a.txt', 1, 'p/a', 'ready', 'pair1', 1),
    ('${AG}', '${T1}', '${PHN}', 'file', 'text/plain', 'b.txt', 1, 'p/b', 'ready', $1, 1)`, [g.id])
  const get = (node, id) => rpc('asn_relay_attach_access', { p_node: node, p_id: id })
  assert.equal((await get(PHN, AT)).path, 'p/a', '上傳的那台照舊')
  assert.deepEqual(await get(W2, AT), { error: 'not_found' }, '同帳號不相干的設備')
  assert.deepEqual(await get(Q2, AT), { error: 'not_found' }, '別的帳號')
  assert.equal((await get(W2, AG)).path, 'p/b', '群組附件照舊')
})

test('#3069 新表與開關：一般角色讀寫不到、叫不動；就算誤給表的權限，列級權限仍一列都不放', { skip }, async () => {
  const { db } = await open()
  await meAndAi(db)
  await db.exec(`
    insert into relay.room_cursors(room_id, identity, node) values ('pair1', '${AI1}', '${W1}');
    insert into relay.dm_legacy_ids(legacy_id, room_id, seq) values ('${U1}', 'pair1', 1);`)
  const as = async (role, sql) => {
    await db.exec(`set role ${role}`)
    try { return (await db.query(sql)).rows } finally { await db.exec('reset role') }
  }
  await db.exec('grant usage on schema relay to anon, authenticated')
  for (const role of ['anon', 'authenticated']) {
    for (const t of ['room_cursors', 'dm_legacy_ids', 'rooms', 'room_members', 'room_messages']) await assert.rejects(as(role, `select * from relay.${t}`), /permission denied/, `${role} ${t}`)
    for (const f of [`relay.dm_rooms_on('${U1}')`, `public.asn_relay_dm_rooms_set('${U1}', true)`]) await assert.rejects(as(role, `select ${f}`), /permission denied/, `${role} ${f}`)
    for (const t of ['room_cursors', 'dm_legacy_ids']) {
      await db.exec(`grant select, insert, update, delete on relay.${t} to ${role}`)
      assert.deepEqual(await as(role, `select * from relay.${t}`), [], `${role} ${t}`)
    }
    await assert.rejects(as(role, `insert into relay.room_cursors(room_id, identity, node) values ('pair1', '${ME}', '${PHN}')`), /row-level security/)
  }
  assert.equal(await one(db, `select has_function_privilege('service_role', 'public.asn_relay_dm_rooms_set(uuid, boolean)', 'execute')`), true)
})

test('#3069 書籤：處理完不超過收到、水位之後的集合不含水位與下一則；清掉訊息時書籤與最後編號不動，舊編號對照跟著刪', { skip }, async () => {
  const { db } = await open()
  await meAndAi(db)
  await db.exec(`select relay.room_append('pair1', '~u:${U1}', 'owner', 't' || n, '{}', 'human', false, '${U1}') from generate_series(2, 6) n`)
  const put = (d, a, ahead) => db.query(`insert into relay.room_cursors(room_id, identity, node, delivered_seq, acked_seq, acked_ahead) values ('pair1', '${AI1}', '${W1}', $1, $2, $3)
    on conflict (room_id, identity, node) do update set delivered_seq = excluded.delivered_seq, acked_seq = excluded.acked_seq, acked_ahead = excluded.acked_ahead`, [d, a, ahead])
  await assert.rejects(put(3, 4, '{}'), /room_cursors_seq_check/)
  await assert.rejects(put(6, 2, '{[3,4)}'), /room_cursors_ahead_check/, '下一則做完了就該推水位')
  await assert.rejects(put(4, 2, '{[5,6)}'), /room_cursors_ahead_check/, '做完的一定收到過')
  await assert.rejects(put(6, 2, '{[4,)}'), /room_cursors_ahead_check/)
  await put(6, 2, '{[4,5),[6,7)}')
  assert.deepEqual((await db.query(`select s, s <@ c.acked_ahead as done from relay.room_cursors c, generate_series(3::bigint, 6) s order by s`)).rows.map(r => r.done), [false, true, false, true])

  await db.exec(`insert into relay.dm_legacy_ids(legacy_id, room_id, seq) select gen_random_uuid(), room_id, seq from relay.room_messages where room_id = 'pair1'`)
  await db.exec(`update relay.room_messages set at = now() - interval '91 days' where room_id = 'pair1' and seq <= 3`)
  await db.exec(await one(db, `select command from cron.job where jobname = 'relay-purge-90d'`))
  assert.deepEqual((await db.query(`select seq::int from relay.dm_legacy_ids order by seq`)).rows.map(r => r.seq), [4, 5, 6])
  assert.deepEqual((await db.query(`select delivered_seq::int d, acked_seq::int a from relay.room_cursors`)).rows, [{ d: 6, a: 2 }])
  assert.equal(await one(db, `select relay.room_append('pair1', '~u:${U1}', 'owner', '新的', '{}', 'human', false, '${U1}')::int`), 7, '編號不重用')
})

test('#3069 開關預設關；只開一個帳號不影響別人，清掉覆寫回到預設，別的帳號設定不動，每次改都留紀錄', { skip }, async () => {
  const { db, rpc } = await open()
  const on = u => one(db, `select relay.dm_rooms_on($1)`, [u])
  assert.deepEqual([await on(U1), await on(U2), await on(null)], [false, false, false])
  assert.deepEqual(await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true }), { ok: true, on: true })
  assert.deepEqual([await on(U1), await on(U2)], [true, false])
  assert.deepEqual(await one(db, `select features from relay.tenants where owner_user = '${U1}'`), { ai_wake_limit: 7, dm_rooms: true })
  assert.deepEqual(await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: false }), { ok: true, on: false })
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: null })
  assert.deepEqual(await one(db, `select features from relay.tenants where owner_user = '${U1}'`), { ai_wake_limit: 7 })
  assert.deepEqual(await rpc('asn_relay_dm_rooms_set', { p_user: T1, p_on: true }), { error: 'not_found' })
  assert.deepEqual((await db.query(`select user_id, detail from relay.account_events where event = 'dm_rooms_set' order by id`)).rows,
    [true, false, null].map(value => ({ user_id: U1, detail: { value } })))
})

test('#3069 同一台同一個 client_id 只能有一則；別台可以相同，沒帶的不受限；系統說明可以記舊代碼', { skip }, async () => {
  const { db } = await open()
  await meAndAi(db)
  const C = 'cccccccc-0000-0000-0000-000000000001'
  const put = (seq, node, client) => db.query(`insert into relay.room_messages(room_id, seq, from_member, trust, body, from_node, client_id) values ('pair1', $1, 'x', 'member', 'b', $2, $3)`, [seq, node, client])
  await put(10, W1, C)
  await assert.rejects(put(11, W1, C), /room_messages_from_client_uidx/)
  await put(12, W2, C)
  await put(13, W1, null)
  await put(14, W1, null)
  const sys = (seq, topic, kind) => db.query(`insert into relay.room_messages(room_id, seq, from_member, trust, body, from_kind, sys_topic) values ('pair1', $1, 'x', 'member', 'b', $3, $2)`, [seq, topic, kind])
  await sys(20, 'sys:account_switched', 'system')
  await sys(21, 'alert:crash', 'system')
  await assert.rejects(sys(22, 'notice:waiting', 'system'), /room_messages_sys_topic_check/)
  await assert.rejects(sys(23, 'sys:x', 'ai'), /room_messages_sys_topic_check/)
})

test('#3069 回復檔：沒有兩人對話時回到套用前的樣子；已經有了就拒絕、什麼都不動', { skip }, async () => {
  const snapshot = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const { db, rpc } = await open(false)
  const old = await one(db, snapshot)
  await db.exec(mig)
  await db.exec(readMigration(IDX))
  await rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  assert.notDeepEqual(await one(db, snapshot), old)
  await addPair(db, 'pair1', ME, AI1)
  await assert.rejects(db.exec(down), /已經有兩人對話/)
  await db.exec('rollback')
  assert.equal(await one(db, `select kind from relay.rooms where id = 'pair1'`), 'pair')
  await db.exec(`delete from relay.rooms where id = 'pair1'`)
  await db.exec(downOf(IDX))
  await db.exec(down)
  const back = await one(db, snapshot)
  for (const part of ['columns', 'indexes', 'constraints']) assert.deepEqual(back[part], old[part], part)
  assert.deepEqual(Object.keys(back.functions).sort(), Object.keys(old.functions).sort())
  const changed = Object.keys(old.functions).filter(k => back.functions[k] !== old.functions[k])
  assert.deepEqual(changed, ['public.asn_relay_attach_access(p_node text, p_id uuid)'], '只有這支原本帶註釋，回復檔不帶註釋所以指紋不同，內容由上面的靜態測試比對')
  assert.deepEqual(await one(db, `select features from relay.tenants where owner_user = '${U1}'`), { ai_wake_limit: 7 })
})

const ROOM_POST_KEY = `
  alter table relay.room_messages add column if not exists client_node text;
  alter table relay.room_messages add column if not exists client_id uuid;
  alter table relay.room_messages add column if not exists client_reply jsonb;
  create unique index if not exists room_messages_client_uidx
    on relay.room_messages (room_id, client_node, client_id) where client_id is not null;`
const ROOM_POST_KEY_DOWN = `
  drop index if exists relay.room_messages_client_uidx;
  alter table relay.room_messages drop column if exists client_reply;
  alter table relay.room_messages drop column if exists client_id;
  alter table relay.room_messages drop column if exists client_node;`
const clientParts = async db => (await db.query(`
  select attname as part from pg_attribute where attrelid = 'relay.room_messages'::regclass and attname like 'client\\_%' and not attisdropped
  union all
  select indexrelid::regclass || ' ' || (regexp_match(pg_get_indexdef(indexrelid), '\\((.*?)\\)'))[1] from pg_index
   where indrelid = 'relay.room_messages'::regclass and indisunique and indisvalid and pg_get_indexdef(indexrelid) like '%client_id%'`)).rows.map(r => r.part).sort()
const PAIR_INDEX = 'relay.room_messages_from_client_uidx from_node, client_id'
const GROUP_PARTS = ['client_id', 'client_node', 'client_reply', 'relay.room_messages_client_uidx room_id, client_node, client_id']
const BOTH = [...GROUP_PARTS, PAIR_INDEX].sort()

test('#3069 和群組發言冪等鍵（#6825）共用 client_id 欄位：誰先套都行，兩支唯一索引都在；只退這張時不動群組那邊的欄位與索引', { skip }, async () => {
  const apply = async (db, steps) => { for (const s of steps) await db.exec(s) }
  const pair = [mig, readMigration(IDX)], pairDown = [downOf(IDX), down]
  const order = async (first, second) => {
    const { db } = await open(false)
    await apply(db, [...first, ...second])
    assert.deepEqual(await clientParts(db), BOTH)
    return db
  }
  const groupFirst = await order([ROOM_POST_KEY], pair)
  await apply(groupFirst, pairDown)
  assert.deepEqual(await clientParts(groupFirst), GROUP_PARTS, '退這張，群組那邊完整留著')
  await apply(groupFirst, pair)
  assert.deepEqual(await clientParts(groupFirst), BOTH, '退完可以再套')

  const pairFirst = await order(pair, [ROOM_POST_KEY])
  await apply(pairFirst, [...pairDown, ROOM_POST_KEY_DOWN])
  assert.deepEqual(await clientParts(pairFirst), [], '先退這張、再退群組那張，兩邊都清乾淨')
})
