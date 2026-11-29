// #2558 migration 20261129500000_partner_sync_rename_dup_names.sql：同一位夥伴同名舊名紀錄有兩筆以上時，改名／讓出名字不再撞主鍵（23505）回 500。
// 1. 靜態：只換一個函式；不刪資料、不動表與授權；三處更新舊名紀錄都只更新最新那一筆；回復腳本本體逐字等於 20261128200000 的函式。
// 2. 實跑（pglite）：三個更新處各自重現（先在上一版紅），新版成功、名單其餘照收、較舊的同名列不動；一般改名不受影響；回復後回到會失敗的舊行為。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const mig = read('../supabase/migrations/20261129500000_partner_sync_rename_dup_names.sql')
const down = read('../supabase/sql/rollback/20261129500000_partner_sync_rename_dup_names_down.sql')
const prev = read('../supabase/migrations/20261128200000_partner_sync_drop_bad_entry.sql')
const base = read('../supabase/migrations/20261022000100_partner_id.sql')

const fnOf = (sql, name) => {
  const i = sql.toLowerCase().indexOf(`create or replace function public.${name}(`)
  assert.ok(i >= 0, name)
  const open = sql.indexOf('$function$', sql.toLowerCase().indexOf('as $function$', i))
  return sql.slice(i, sql.indexOf('$function$;', open + 10) + '$function$;'.length)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const norm = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const CORE = 'asn_relay_partner_sync_core'

test('靜態：只換 asn_relay_partner_sync_core 一個函式；不刪資料、不動表與授權；屬性與上一版相同', () => {
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 1)
  assert.doesNotMatch(c, /drop table|drop column|alter table|alter column|truncate|drop function|grant |revoke |delete from relay\.partner_names/i)
  assert.match(c, /^begin;$/m)
  assert.match(c, /^commit;$/m)
  const head = f => fnOf(f, CORE).split(/as \$function\$/i)[0]
  assert.equal(norm(head(mig)), norm(head(prev)))
})

test('靜態：三處更新舊名紀錄時間都只更新最新那一筆', () => {
  const f = fnOf(mig, CORE)
  assert.equal((f.match(/max\(m\.renamed_at\)/g) ?? []).length, 3)
  assert.ok(f.includes('where partner_id = v_pid and name = v_p.current_name'))
})

test('靜態：除了那三處的限定條件，其餘邏輯行與上一版逐行相同', () => {
  const lines = f => fnOf(f, CORE).split('\n').map(l => norm(l)).filter(l => l && !l.startsWith('--'))
  const mine = lines(mig)
  let at = 0
  for (const l of lines(prev)) {
    if (l.startsWith('update relay.partner_names set renamed_at = now() where partner_id = v_pid')) continue // 該行加了限定條件而斷成兩行，由上一個測試驗
    const i = mine.indexOf(l, at)
    assert.ok(i >= 0, `上一版這一行在新函式裡不見了（或順序變了）：${l}`)
    at = i + 1
  }
})

test('靜態：回復腳本的函式與上一版（20261128200000）逐字相同', () => {
  assert.equal(norm(fnOf(down, CORE)), norm(fnOf(prev, CORE)))
  assert.match(code(down), /^begin;$/m)
  assert.match(code(down), /^commit;$/m)
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
closeAtEnd()

// stage: 'prev' 只套上一版；'new' 再套本次修正
async function boot(stage = 'new') {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, tenant_id uuid, status text default 'active');
    create table relay.messages(id uuid primary key default gen_random_uuid(), from_node text, from_agent text, to_node text, to_agent text, body text);
    insert into relay.nodes values ('N1', gen_random_uuid(), 'active');`)
  await db.exec(base.replace(/create extension if not exists pg_cron;[\s\S]*?\$\$\);\n/, ''))
  await db.exec(`alter function public.irori_relay_partner_sync(text, jsonb) rename to ${CORE}`)
  await db.exec(prev)
  if (stage === 'new') await db.exec(mig)
  return db
}
const sync = async (db, ws) => (await db.query(`select public.${CORE}($1, $2::jsonb) r`, ['N1', JSON.stringify(ws)])).rows[0].r
const S1 = 'sess-0001-aaaa', S2 = 'sess-0002-bbbb'
const rel = sid => ({ released: true, session_id: sid })
const idOf = (r, name) => r.partners.find(p => p.name === name)?.partner_id
// 補成「同一位同名舊名已有兩筆」（#2507 之前留下的舊資料）
const addDup = (db, pid, name) => db.exec(`insert into relay.partner_names (partner_id, name, renamed_at) values
  ('${pid}', '${name}', now() - interval '2 days'), ('${pid}', '${name}', now() - interval '1 day')`)
const rows = async (db, pid, name) => (await db.query(
  `select (renamed_at > now() - interval '1 hour') as fresh from relay.partner_names where partner_id = $1 and name = $2 order by renamed_at`, [pid, name])).rows.map(x => x.fresh)

test('實跑 ①：自己改名（改名那段）——同名舊名有兩筆，上一版丟 23505，新版成功且只更新最新一筆', { skip }, async () => {
  const setup = async db => {
    const pid = idOf(await sync(db, [{ name: '甲', session_id: S1 }]), '甲')
    await addDup(db, pid, '甲')
    await addDup(db, pid, '乙') // 新名、舊名兩邊都各兩列（真實資料的形狀）
    return pid
  }
  const old = await boot('prev')
  await setup(old)
  await assert.rejects(sync(old, [{ name: '乙', session_id: S1 }, { name: '丙', session_id: S2 }]), /partner_names_pkey|duplicate key/)

  const db = await boot()
  const pid = await setup(db)
  const r = await sync(db, [{ name: '乙', session_id: S1 }, { name: '丙', session_id: S2 }])
  assert.deepEqual(r.partners.map(p => p.name), ['乙', '丙'], '名單其他照收')
  assert.equal(idOf(r, '乙'), pid)
  assert.deepEqual(await rows(db, pid, '甲'), [false, true], '較舊那筆不動、最新那筆更新成現在，沒有刪任何一筆')
})

test('實跑 ②：讓出名字（d／bump 那段）——另一位夥伴同名舊名有兩筆', { skip }, async () => {
  const setup = async db => {
    const r0 = await sync(db, [{ name: '甲', session_id: S1 }, { name: '丙', session_id: S2 }])
    const pidD = idOf(r0, '丙')
    await addDup(db, pidD, '丙')
    return { pidA: idOf(r0, '甲'), pidD }
  }
  // 甲（S1）改名成「丙」，原本掛著「丙」的那位要讓出現名
  const list = [{ name: '丙', session_id: S1 }]
  const old = await boot('prev')
  await setup(old)
  await assert.rejects(sync(old, list), /partner_names_pkey|duplicate key/)

  const db = await boot()
  const { pidA, pidD } = await setup(db)
  const r = await sync(db, list)
  assert.equal(idOf(r, '丙'), pidA)
  assert.deepEqual(await rows(db, pidD, '丙'), [false, true])
  assert.equal((await db.query('select current_name from relay.partners where partner_id = $1', [pidD])).rows[0].current_name, null)
})

test('實跑 ③：被丟條目讓出現名（released 那段）——同名舊名有兩筆', { skip }, async () => {
  const setup = async db => {
    const pid = idOf(await sync(db, [{ name: '甲', session_id: S1 }]), '甲')
    await addDup(db, pid, '甲')
    return pid
  }
  const list = [rel(S1), { name: '乙', session_id: S2 }]
  const old = await boot('prev')
  await setup(old)
  await assert.rejects(sync(old, list), /partner_names_pkey|duplicate key/)

  const db = await boot()
  const pid = await setup(db)
  const r = await sync(db, list)
  assert.deepEqual(r.partners.map(p => p.name), ['乙'])
  assert.deepEqual(await rows(db, pid, '甲'), [false, true])
})

test('實跑 ④：一般改名不受影響——沒有重複舊名時結果與上一版相同（記一筆舊名，來回改名不增加）', { skip }, async () => {
  const run = async db => {
    const pid = idOf(await sync(db, [{ name: '甲', session_id: S1 }]), '甲')
    for (let i = 0; i < 5; i++) {
      await sync(db, [{ name: '乙', session_id: S1 }])
      await sync(db, [{ name: '甲', session_id: S1 }])
    }
    return (await db.query('select partner_id, name from relay.partner_names order by partner_id, name')).rows.map(x => `${x.partner_id === pid ? 'P' : '?'}:${x.name}`)
  }
  const a = await run(await boot('prev'))
  const b = await run(await boot())
  assert.deepEqual(b, a)
  assert.deepEqual(b, ['P:乙', 'P:甲'])
})

test('實跑：回復腳本把函式換回上一版——重複舊名的改名又會失敗', { skip }, async () => {
  const db = await boot()
  await db.exec(down)
  const pid = idOf(await sync(db, [{ name: '甲', session_id: S1 }]), '甲')
  await addDup(db, pid, '甲')
  await assert.rejects(sync(db, [{ name: '乙', session_id: S1 }]), /partner_names_pkey|duplicate key/)
})
