import { closeAtEnd, fastPGlite, keepUntilEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const FILE = '20261229133000_group_list_unread_once.sql'
const mig = runnable(readMigration(FILE)), down = readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const T = uuid(11), U1 = uuid(1), U2 = uuid(2)
const LIST = 'public.asn_relay_group_list(text, boolean, uuid)'
const PEOPLE = 12, POSTS = 300

async function boot() {
  const db = keepUntilEnd(new PGlite())
  await db.exec(SUPABASE_STUBS)
  const files = migrationFiles()
  for (const f of files.slice(0, files.indexOf(FILE))) await db.exec(runnable(readMigration(f)))
  const steps = [await def(db)]
  const crlf = sql => sql.replaceAll('\n', '\r\n')
  for (const sql of [mig, down, down, mig, mig, crlf(down), crlf(mig)]) {
    await db.exec(sql)
    steps.push(await def(db))
  }
  await db.exec(`set session_replication_role = replica;
    insert into relay.tenants(id, owner_user, owner_name) values ('${T}', '${U1}', '小文'), ('${uuid(12)}', '${U2}', '阿寶');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, status, owner_user, last_seen_at) values
      ('n1', '家用機', 'k1', 'b1', 'owner', '${T}', 'active', '${U1}', now()), ('n2', '筆電', 'k2', 'b2', 'member', '${T}', 'active', '${U1}', now()),
      ('n3', '別人的', 'k3', 'b3', 'member', '${uuid(12)}', 'active', '${U2}', now()), ('n4', '空的', 'k4', 'b4', 'member', '${T}', 'active', '${U1}', now());
    insert into relay.partners(partner_id, tenant_id, node, current_name, engine) select 'p_' || lpad(i::text, 20, '0'), '${T}', 'n1', 'a' || i, 'claude' from generate_series(1, ${PEOPLE}) i;
    insert into relay.rooms(id, name, created_by, tenant_id, last_seq, kind) select 'g' || g, '群' || g, 'n1', '${T}', case when g = 4 then 0 else ${POSTS} end, 'group' from generate_series(1, 4) g;
    insert into relay.room_members(room_id, member, role, joined_at, left_at, partner_id, read_seq, visible_from_seq)
      select 'g' || g, 'n1~a' || i, 'member', now(), case when i = 5 and g = 2 then now() end, case when i % 2 = 0 then 'p_' || lpad(i::text, 20, '0') end,
        (array[0, 1, ${POSTS - 1}, ${POSTS}, ${POSTS + 9}, i * 23 % ${POSTS}, 150, 150])[1 + (i + g) % 8], case when i % 3 = 0 then (i * 31 + g * 7) % ${POSTS} else 0 end
      from generate_series(1, 4) g, generate_series(1, ${PEOPLE}) i
      union all select 'g' || g, m, 'member', now(), null, null, g * 40, 0 from generate_series(1, 4) g, unnest(array['~owner', '~u:${U1}', '~u:${U2}', 'n2', 'n3~a1']) m;
    insert into relay.room_messages(room_id, seq, trust, from_member, from_kind, is_seed, body, at)
      select 'g' || g, s, 'member', case s % 7 when 0 then '~u:${U1}' when 1 then '~owner' when 2 then 'n3~a1' else 'n1~a' || (1 + s * g % ${PEOPLE}) end,
        (array['ai', 'human', 'system', null])[1 + s % 4], s % 11 = 0, '第 ' || s || ' 則', now() - (${POSTS} - s) * interval '1 minute'
      from generate_series(1, 3) g, generate_series(1, ${POSTS}) s where s % 13 <> 0 and not (g = 3 and s > 280);
    set session_replication_role = origin; analyze;`)
  return { db, steps, later: files.slice(files.indexOf(FILE) + 1) }
}
const one = async (db, sql, args) => Object.values((await db.query(sql, args)).rows[0])[0]
const def = db => one(db, `select pg_get_functiondef('${LIST}'::regprocedure)`)
const w = PGlite && await boot()
const ASKS = [['n1', false, null], ['n1', false, U1], ['n1', true, null], ['n2', false, U1], ['n3', false, U2], ['n3', false, null], ['n4', false, null]]
const seen = async db => {
  const out = []
  for (const a of ASKS) out.push(await one(db, 'select public.asn_relay_group_list($1, $2, $3)::text', a))
  return out
}
async function reads(db) {
  await db.exec('begin; set local enable_seqscan = off')
  try {
    const count = () => one(db, "select (seq_tup_read + coalesce(idx_tup_fetch, 0))::int from pg_stat_xact_all_tables where relid = 'relay.room_messages'::regclass")
    const start = await count()
    await db.query("select public.asn_relay_group_list('n1', false, null)")
    return await count() - start
  } finally { await db.exec('rollback') }
}
async function underOld(run) {
  await w.db.exec(down)
  try { return await run() } finally { await w.db.exec(mig) }
}

test('#7643 群組清單回的內容跟原本一字不差：讀完的、沒讀的、中途加入的、已離開的、真人、主人、別人的設備、空的群組', { skip }, async () => {
  const now = await seen(w.db)
  assert.deepEqual(now, await underOld(() => seen(w.db)))
  const mine = JSON.parse(now[0]).rooms.flatMap(r => r.mine)
  assert.equal(mine.length, 4 * PEOPLE - 1)
  const unread = new Set(mine.map(m => m.unread))
  assert.ok(unread.has(0) && unread.has(1) && unread.size > 12, `資料要夠雜：${[...unread]}`)
  assert.ok(mine.every(m => Number.isInteger(m.unread)))
  assert.deepEqual(JSON.parse(now[6]).rooms, [])
  assert.ok(now.slice(1, 6).every(t => JSON.parse(t).rooms.length > 0))
})

test('#7643 還原驗證：漏扣自己發的、差一則、算進系統和帶入的、中途加入的看到以前的，比對都要紅', { skip }, async () => {
  const good = await def(w.db), right = await seen(w.db)
  for (const [was, bad] of [[' and f.from_member <> rm.member', ''], ['m.seq - 1', 'm.seq'], [" and m.from_kind is distinct from 'system'", ''], ['not m.is_seed', 'true'], ['greatest(rm.read_seq, rm.visible_from_seq)', 'rm.read_seq']]) {
    assert.equal(good.split(was).length, 2, was)
    await w.db.exec(good.replace(was, () => bad))
    try { assert.notDeepEqual(await seen(w.db), right, was) } finally { await w.db.exec(good) }
  }
})

test('#7643 回復檔退回後定義逐字相同，兩邊都可以重跑，檔案換行是 CRLF 也一樣', { skip }, () => {
  const [before, applied, back, backAgain, again, twice, backCrlf, againCrlf] = w.steps
  assert.notEqual(applied, before)
  assert.deepEqual([back, backAgain], [before, before])
  assert.deepEqual([again, twice], [applied, applied])
  assert.deepEqual([backCrlf, againCrlf], [before, applied])
})

test('#7643 函式被改成別的樣子時照實報錯，不會套一半', { skip }, async () => {
  await underOld(async () => {
    const old = await def(w.db)
    const other = old.replace('and not m.is_seed and', 'and m.is_seed is not true and')
    assert.notEqual(other, old)
    await w.db.exec(other)
    await assert.rejects(w.db.exec(mig), /未讀數的第 2 處接不上去/)
    await w.db.exec('rollback')
    assert.equal(await def(w.db), other)
    await w.db.exec(old)
  })
})

test('#7643 每個群組的訊息只讀一輪，不再每位夥伴各讀一輪；後面的 migration 套完也一樣', { skip }, async () => {
  const total = await one(w.db, 'select count(*)::int from relay.room_messages')
  const was = await underOld(() => reads(w.db))
  assert.ok(was > total * 3, `原本的寫法讀了 ${was} 則，這支測試要分得出來`)
  for (const f of w.later) await w.db.exec(runnable(readMigration(f)))
  const now = await reads(w.db)
  assert.ok(now <= total * 1.2, `三個群組共 ${total} 則，讀了 ${now} 則`)
})
