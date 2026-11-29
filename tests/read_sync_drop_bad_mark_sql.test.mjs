// #2511 migration 20261129600000_read_sync_drop_bad_mark.sql：已讀同步（read_sync）的 p_marks 裡有一筆壞，只丟那一筆、其餘照收，
// 回應多列 dropped（筆數）與 dropped_reasons（原因代碼）；沒丟就不帶這兩個鍵。
// 1. 靜態：只換 asn_relay_read_sync 一支；授權只給 service_role；回復檔的函式本體與上一版（20261023080000）逐字相同。
// 2. 實跑（pglite；沒裝略過）：全好 → 與舊版回應逐字相同；一壞兩好；全壞不寫；控制字元；非陣列／超量照舊整份拒；
//    2000 鍵上限只算收下的；舊定義整份拒（拿掉修正會紅）；套回復檔回到整份拒。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261129600000_read_sync_drop_bad_mark.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8'))
const old = read('20261023080000_read_sync.sql')
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../supabase/sql/rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))

const body = (sql, name) => { const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`); assert.ok(s >= 0, name); return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11) }
const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const SIG = 'asn_relay_read_sync(text, uuid, jsonb)'

test('靜態：只換一支函式；不動資料表；授權只給 service_role；屬性與上一版相同；版本號不撞且晚於上一支', () => {
  const files = fs.readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261129600000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf('20261129500000_partner_sync_rename_dup_names.sql'))
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 1)
  assert.doesNotMatch(c, /drop table|drop column|alter table|alter column|truncate|drop function|create table/i)
  assert.doesNotMatch(c, /grant [^;]*to (anon|authenticated|public)/)
  assert.match(c, /^begin;$/m); assert.match(c, /^commit;$/m)
  assert.ok(mig.includes(`revoke all on function public.${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.${SIG} to service_role;`))
  const head = sql => squash(body(sql, 'public.asn_relay_read_sync').split(/as \$function\$/i)[0])
  assert.equal(head(mig), head(old))
})

test('靜態：驗的規則沒放寬——名單層級（陣列、100 筆）、授權、key 長度、at 範圍都還在；新增控制字元規則；2000 上限只看收下的', () => {
  const f = body(mig, 'public.asn_relay_read_sync')
  for (const piece of [
    "jsonb_typeof(p_marks) <> 'array' or jsonb_array_length(p_marks) > 100",
    "public.asn_user_owns_node(p_signed_user, p_actor)", "'forbidden'",
    "char_length(m->>'key') not between 3 and 140", "(m->>'at')::numeric <= 0 or (m->>'at')::numeric > 4102444800000",
    "jsonb_typeof(m->'key'), '') <> 'string'", "jsonb_typeof(m->'at'), '') <> 'number'",
    "[\\u0001-\\u001f\\u007f]", ">= 2000", "jsonb_array_elements(v_good)"]) assert.ok(f.includes(piece), piece)
  assert.doesNotMatch(f, /jsonb_array_elements\(p_marks\) e/, '上限那段不再看全部（含壞的）')
})

test('靜態：回復檔的函式與上一版逐字相同、權限照舊', () => {
  assert.equal(squash(body(down, 'public.asn_relay_read_sync')), squash(body(old, 'public.asn_relay_read_sync')))
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  assert.ok(down.includes(`revoke all on function public.${SIG} from public, anon, authenticated;`))
  assert.ok(down.includes(`grant execute on function public.${SIG} to service_role;`))
  assert.doesNotMatch(code(down), /drop function|alter table|drop table/i)
})

const PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111'
const K = 'p_0123456789abcdef0123'

// which：'old'＝只套舊定義；'new'＝舊＋新；'down'＝舊＋新＋回復檔
async function boot(which = 'new') {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', owner_user uuid);
    create function public.asn_user_owns_node(p_user uuid, p_node text) returns boolean language sql stable as
      $$ select p_user is not null and exists (select 1 from relay.nodes n where n.id = p_node and n.status = 'active' and n.owner_user = p_user) $$;
    insert into relay.nodes(id, owner_user) values ('PH', '${U1}');`)
  await db.exec(old)
  if (which !== 'old') await db.exec(mig)
  if (which === 'down') await db.exec(down)
  const sync = async (marks, user = U1) => (await db.query('select public.asn_relay_read_sync($1,$2,$3::jsonb) r', ['PH', user, JSON.stringify(marks)])).rows[0].r
  const stored = async () => (await db.query(`select key, floor(extract(epoch from read_at) * 1000)::bigint::text as ms from relay.read_marks order by key`)).rows.map(r => [r.key, Number(r.ms)])
  return { db, sync, stored }
}

test('實跑：全部正常 → 回應與舊版逐字相同（沒有 dropped、dropped_reasons），兩版寫入也相同', { skip }, async () => {
  const marks = [{ key: K, at: 2000 }, { key: 'n:H/小文', at: 500 }, { key: K, at: 1500 }]
  const a = await boot('old'), b = await boot('new')
  const ra = await a.sync(marks), rb = await b.sync(marks)
  assert.deepEqual(rb, ra)
  assert.deepEqual(rb, { ok: true, marks: { [K]: 2000, 'n:H/小文': 500 } })
  assert.deepEqual(await b.stored(), await a.stored())
  assert.deepEqual(await b.sync([]), { ok: true, marks: { [K]: 2000, 'n:H/小文': 500 } }, '空陣列＝只取回')
  assert.equal((await b.sync([], null)).error, 'forbidden', '授權照舊')
})

test('實跑：舊定義整批被拒（拿掉修正會紅）', { skip }, async () => {
  const { sync, stored } = await boot('old')
  const r = await sync([{ key: 'n:H/a', at: 5 }, { key: 'ab', at: 5 }, { key: 'n:H/b', at: 6 }])
  assert.equal(r.error, 'bad_request')
  assert.deepEqual(await stored(), [])
})

test('實跑：一壞兩好 → 兩筆照寫、回成功、dropped 為筆數與原因代碼', { skip }, async () => {
  const { sync, stored } = await boot()
  const r = await sync([{ key: 'n:H/a', at: 5 }, { key: 'ab', at: 5 }, { key: 'n:H/b', at: 6 }])
  assert.deepEqual(r, { ok: true, marks: { 'n:H/a': 5, 'n:H/b': 6 }, dropped: 1, dropped_reasons: ['bad_key'] })
  assert.deepEqual(await stored(), [['n:H/a', 5], ['n:H/b', 6]])
  assert.ok(!JSON.stringify(r.dropped_reasons).includes('ab'), '回應不含鍵原文')
})

test('實跑：原因代碼逐一，含控制字元的鍵算壞', { skip }, async () => {
  const { sync, stored } = await boot()
  const good = { key: 'n:H/ok', at: 7 }
  const cases = [
    [null, 'not_object'], ['x', 'not_object'], [[1], 'not_object'], [5, 'not_object'],
    [{ key: 'ab', at: 5 }, 'bad_key'], [{ key: 'x'.repeat(141), at: 5 }, 'bad_key'], [{ key: 5, at: 5 }, 'bad_key'], [{ at: 5 }, 'bad_key'], [{ key: null, at: 5 }, 'bad_key'],
    [{ key: 'a\nb', at: 5 }, 'bad_key'], [{ key: 'a\tb', at: 5 }, 'bad_key'], [{ key: 'a\u007fb', at: 5 }, 'bad_key'], [{ key: 'a\u0001b', at: 5 }, 'bad_key'],
    [{ key: 'abc', at: 0 }, 'bad_at'], [{ key: 'abc', at: -5 }, 'bad_at'], [{ key: 'abc', at: '5' }, 'bad_at'], [{ key: 'abc' }, 'bad_at'],
    [{ key: 'abc', at: 4102444800001 }, 'bad_at'], [{ key: 'abc', at: null }, 'bad_at'],
  ]
  for (const [bad, reason] of cases) {
    const r = await sync([good, bad])
    assert.deepEqual(r, { ok: true, marks: { 'n:H/ok': 7 }, dropped: 1, dropped_reasons: [reason] }, JSON.stringify(bad))
  }
  assert.deepEqual(await stored(), [['n:H/ok', 7]], '壞的都沒寫進去')
  // 邊界值仍收：3 字、140 字、at 剛好上限、含非控制的中文與空白
  const edge = [{ key: 'abc', at: 1 }, { key: 'k'.repeat(140), at: 4102444800000 }, { key: 'n:H/小 文', at: 9 }]
  const r = await sync(edge)
  assert.equal(r.dropped, undefined)
  assert.equal(Object.keys(r.marks).length, 4)
  // 多筆壞：順序照原順序
  assert.deepEqual((await sync([{ key: 'a', at: 1 }, null, { key: 'abc', at: 0 }])).dropped_reasons, ['bad_key', 'not_object', 'bad_at'])
})

test('實跑：全部都壞 → 不寫、回成功＋目前已存的 marks＋dropped', { skip }, async () => {
  const { sync, stored } = await boot()
  await sync([{ key: 'n:H/keep', at: 11 }])
  const r = await sync([{ key: 'ab', at: 5 }, null, { key: 'abc', at: 0 }])
  assert.deepEqual(r, { ok: true, marks: { 'n:H/keep': 11 }, dropped: 3, dropped_reasons: ['bad_key', 'not_object', 'bad_at'] })
  assert.deepEqual(await stored(), [['n:H/keep', 11]])
})

test('實跑：名單層級照舊整份拒——不是陣列、null、超過 100 筆；剛好 100 筆收', { skip }, async () => {
  const { sync, stored } = await boot()
  const mk = n => Array.from({ length: n }, (_, i) => ({ key: `n:H/${i}`, at: 5 }))
  assert.equal((await sync({ not: 'array' })).error, 'bad_request')
  assert.equal((await sync('x')).error, 'bad_request')
  assert.equal((await sync(null)).error, 'bad_request')
  assert.equal((await sync(mk(101))).error, 'bad_request')
  assert.deepEqual(await stored(), [])
  const r = await sync(mk(100))
  assert.equal(r.ok, true); assert.equal(Object.keys(r.marks).length, 100)
})

test('實跑：2000 鍵上限只算收下的——壞的新鍵不算新增；好的新鍵仍被擋；已有的鍵照常更新', { skip }, async () => {
  const { sync, db } = await boot()
  await db.exec(`insert into relay.read_marks(user_id, key, read_at) select '${U1}', 'bulk' || g, now() from generate_series(1, 2000) g`)
  // 只有壞的新鍵＋已有的鍵：不該被 rate_limited
  const r = await sync([{ key: 'bulk1', at: 4 }, { key: 'n:H/壞\n', at: 5 }])
  assert.equal(r.ok, true); assert.equal(r.dropped, 1); assert.deepEqual(r.dropped_reasons, ['bad_key'])
  // 全壞也不該被擋
  assert.equal((await sync([{ key: 'zz', at: 5 }])).dropped, 1)
  // 收下的裡面有新鍵：照舊擋
  assert.equal((await sync([{ key: 'n:H/new', at: 5 }, { key: 'zz', at: 5 }])).error, 'rate_limited')
})

test('實跑：只往前、未來時間夾住、過期清掉，與改之前一致', { skip }, async () => {
  const { sync, db } = await boot()
  assert.equal((await sync([{ key: K, at: 3000 }])).marks[K], 3000)
  assert.equal((await sync([{ key: K, at: 1000 }, { key: 'ab', at: 1 }])).marks[K], 3000, '舊位置晚到不倒退（有壞的夾帶也一樣）')
  const far = (await sync([{ key: 'n:H/future', at: 4000000000000 }])).marks['n:H/future']
  assert.ok(far < Date.now() + 6 * 60_000)
  await db.exec(`insert into relay.read_marks(user_id, key, read_at, updated_at) values ('${U1}', 'oldone', now(), now() - interval '91 days')`)
  assert.ok(!('oldone' in (await sync([])).marks))
})

test('實跑：套回復檔後回到整批拒絕，好的回報照常', { skip }, async () => {
  const { sync, stored } = await boot('down')
  const r = await sync([{ key: 'n:H/a', at: 5 }, { key: 'ab', at: 5 }])
  assert.equal(r.error, 'bad_request')
  assert.deepEqual(await stored(), [])
  assert.deepEqual(await sync([{ key: 'n:H/a', at: 5 }]), { ok: true, marks: { 'n:H/a': 5 } })
})

closeAtEnd()
