// #2512 migration 20261129700000_usage_report_drop_bad_row.sql：每小時用量回報（usage_report）的 p_rows 裡有一列壞，只丟那一列、其餘照收，
// 回應多列 dropped（筆數）與 dropped_reasons（原因代碼）；沒丟就不帶這兩個鍵。
// 1. 靜態：只換 asn_relay_usage_report 一支；授權只給 service_role；回復檔的函式本體與上一版（20261024100000）逐字相同。
// 2. 實跑（pglite；沒裝略過）：全好 → 與舊版回應逐字相同；一壞兩好；全壞不寫；各原因代碼；非陣列／空／超量照舊整份拒；
//    舊定義整份拒（拿掉修正會紅）；套回復檔回到整份拒。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261129700000_usage_report_drop_bad_row.sql'
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8'))
const old = read('20261024100000_node_usage_hourly.sql')
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../supabase/sql/rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))

const body = (sql, name) => { const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`); assert.ok(s >= 0, name); return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11) }
const squash = s => s.replace(/\s+/g, ' ').trim().toLowerCase()
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const SIG = 'asn_relay_usage_report(text, jsonb)'

test('靜態：只換一支函式；不動資料表；授權只給 service_role；屬性與上一版相同；版本號不撞且晚於上一支', () => {
  const files = fs.readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.equal(files.filter(f => f.startsWith('20261129700000_')).length, 1, '版本號沒撞')
  assert.ok(files.indexOf(F) > files.indexOf('20261129600000_read_sync_drop_bad_mark.sql'))
  const c = code(mig)
  assert.equal((c.match(/create or replace function/gi) ?? []).length, 1)
  assert.doesNotMatch(c, /drop table|drop column|alter table|alter column|truncate|drop function|create table/i)
  assert.doesNotMatch(c, /grant [^;]*to (anon|authenticated|public)/)
  assert.match(c, /^begin;$/m); assert.match(c, /^commit;$/m)
  assert.ok(mig.includes(`revoke all on function public.${SIG} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.${SIG} to service_role;`))
  const head = sql => squash(body(sql, 'public.asn_relay_usage_report').split(/as \$function\$/i)[0])
  assert.equal(head(mig), head(old))
})

test('靜態：驗的規則沒放寬——名單層級（陣列、1～48 筆）、授權、時段範圍、七個計數欄位的格式都還在', () => {
  const f = body(mig, 'public.asn_relay_usage_report')
  for (const piece of [
    "p_node is null or not exists (select 1 from relay.nodes where id = p_node and status = 'active')", "'forbidden'",
    "jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 48",
    "coalesce(jsonb_typeof(r), '') <> 'object'", "coalesce(jsonb_typeof(r->'hour'), '') <> 'string'",
    "v_hour <> date_trunc('hour', v_hour) or v_hour < timestamptz '2020-01-01' or v_hour > now() + interval '1 hour'",
    "coalesce(jsonb_typeof(r->f), '') <> 'number' or (r->>f) !~ '^[0-9]{1,15}$'",
    "'input_tokens','cache_read_tokens','cache_creation_tokens','output_tokens','tasks_ok','tasks_failed','rounds'"]) assert.ok(f.includes(piece), piece)
  assert.match(f, /jsonb_array_elements\(v_good\)/, '只寫收下的')
})

test('靜態：回復檔的函式與上一版逐字相同、權限照舊', () => {
  assert.equal(squash(body(down, 'public.asn_relay_usage_report')), squash(body(old, 'public.asn_relay_usage_report')))
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  assert.ok(down.includes(`revoke all on function public.${SIG} from public, anon, authenticated;`))
  assert.ok(down.includes(`grant execute on function public.${SIG} to service_role;`))
  assert.doesNotMatch(code(down), /drop function|alter table|drop table/i)
})

const PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const FIELDS = ['input_tokens', 'cache_read_tokens', 'cache_creation_tokens', 'output_tokens', 'tasks_ok', 'tasks_failed', 'rounds']
// 一個固定的過去整點（不會因為時間流逝變成「太未來」；比 2020-01-01 晚）
const H = n => new Date(Date.UTC(2026, 9, 24, 0, 0, 0) + n * 3600_000).toISOString().replace('.000Z', 'Z')
const row = (n = 1, extra = {}) => ({ hour: H(n), input_tokens: 10 + n, cache_read_tokens: 20, cache_creation_tokens: 30, output_tokens: 40, tasks_ok: 1, tasks_failed: 0, rounds: 2, ...extra })

// which：'old'＝只套舊定義；'new'＝舊＋新；'down'＝舊＋新＋回復檔
async function boot(which = 'new') {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active');
    insert into relay.nodes(id) values ('N1');
    insert into relay.nodes(id, status) values ('N2', 'revoked');`)
  await db.exec(old)
  if (which !== 'old') await db.exec(mig)
  if (which === 'down') await db.exec(down)
  const report = async (rows, node = 'N1') => (await db.query('select public.asn_relay_usage_report($1,$2::jsonb) r', [node, JSON.stringify(rows)])).rows[0].r
  const stored = async () => (await db.query(`select to_char(hour at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') h, input_tokens::text i from relay.node_usage_hourly order by hour`)).rows.map(r => [r.h, Number(r.i)])
  return { db, report, stored }
}

test('實跑：全部正常 → 回應與舊版逐字相同（沒有 dropped、dropped_reasons），兩版寫入也相同', { skip }, async () => {
  const rows = [row(1), row(2), row(1, { input_tokens: 99 })]
  const a = await boot('old'), b = await boot('new')
  const ra = await a.report(rows), rb = await b.report(rows)
  assert.deepEqual(rb, ra)
  assert.deepEqual(rb, { ok: true, saved: 3 })
  assert.deepEqual(await b.stored(), await a.stored())
  assert.deepEqual(await b.stored(), [[H(1), 99], [H(2), 12]], '同鍵重送＝覆寫')
  assert.equal((await b.report([row(1)], 'N2')).error, 'forbidden', '授權照舊')
  assert.equal((await b.report([row(1)], 'NOPE')).error, 'forbidden')
})

test('實跑：舊定義整批被拒（拿掉修正會紅）', { skip }, async () => {
  const { report, stored } = await boot('old')
  const r = await report([row(1), row(2, { rounds: -1 }), row(3)])
  assert.equal(r.error, 'bad_request')
  assert.deepEqual(await stored(), [])
})

test('實跑：一壞兩好 → 兩筆照寫、回成功、dropped 為筆數與原因代碼', { skip }, async () => {
  const { report, stored } = await boot()
  const r = await report([row(1), row(2, { rounds: -1 }), row(3)])
  assert.deepEqual(r, { ok: true, saved: 2, dropped: 1, dropped_reasons: ['bad_count'] })
  assert.deepEqual(await stored(), [[H(1), 11], [H(3), 13]])
})

test('實跑：原因代碼逐一（一列一個；hour 先於計數欄位判斷）', { skip }, async () => {
  const { report, stored } = await boot()
  const lack = f => { const x = row(5); delete x[f]; return x }
  const future = new Date(Date.now() + 3 * 3600_000); future.setUTCMinutes(0, 0, 0)
  const cases = [
    [null, 'not_object'], ['x', 'not_object'], [[1], 'not_object'], [5, 'not_object'],
    [row(5, { hour: '2026-10-24T11:30:00Z' }), 'bad_hour'], // 非整點
    [row(5, { hour: 'not-a-time' }), 'bad_hour'],
    [row(5, { hour: '2019-12-31T23:00:00Z' }), 'bad_hour'], // 太舊
    [row(5, { hour: future.toISOString() }), 'bad_hour'], // 太未來
    [row(5, { hour: 5 }), 'bad_hour'], [row(5, { hour: null }), 'bad_hour'], [lack('hour'), 'bad_hour'],
    ...FIELDS.flatMap(f => [
      [row(5, { [f]: -1 }), 'bad_count'], [row(5, { [f]: 1.5 }), 'bad_count'], [row(5, { [f]: '3' }), 'bad_count'],
      [row(5, { [f]: 1e15 }), 'bad_count'], [row(5, { [f]: null }), 'bad_count'], [lack(f), 'bad_count'],
    ]),
    [row(5, { hour: 'not-a-time', rounds: -1 }), 'bad_hour'], // 兩樣都壞：先判 hour
  ]
  for (const [bad, reason] of cases) {
    const r = await report([row(1), bad])
    assert.deepEqual(r, { ok: true, saved: 1, dropped: 1, dropped_reasons: [reason] }, JSON.stringify(bad))
  }
  assert.deepEqual(await stored(), [[H(1), 11]], '壞的都沒寫進去')
  // 邊界值仍收：15 位數字、0、剛好現在這一小時之後一小時內
  const edge = await report([row(6, { rounds: 999999999999999, tasks_ok: 0 }), row(7, { hour: new Date(Math.floor(Date.now() / 3600_000) * 3600_000).toISOString() })])
  assert.deepEqual(edge, { ok: true, saved: 2 })
  // 多筆壞：順序照原順序
  assert.deepEqual((await report([null, row(5, { rounds: -1 }), row(5, { hour: 'x' }), row(8)])).dropped_reasons, ['not_object', 'bad_count', 'bad_hour'])
})

test('實跑：全部都壞 → 不寫、回成功＋saved 0＋dropped', { skip }, async () => {
  const { report, stored } = await boot()
  await report([row(1)])
  const r = await report([null, row(2, { rounds: -1 }), row(3, { hour: 'x' })])
  assert.deepEqual(r, { ok: true, saved: 0, dropped: 3, dropped_reasons: ['not_object', 'bad_count', 'bad_hour'] })
  assert.deepEqual(await stored(), [[H(1), 11]])
})

test('實跑：名單層級照舊整份拒——不是陣列、null、空陣列、超過 48 筆；剛好 48 筆收', { skip }, async () => {
  const { report, stored } = await boot()
  const mk = n => Array.from({ length: n }, (_, i) => row(i + 1))
  assert.equal((await report({ not: 'array' })).error, 'bad_request')
  assert.equal((await report('x')).error, 'bad_request')
  assert.equal((await report(null)).error, 'bad_request')
  assert.equal((await report([])).error, 'bad_request')
  assert.equal((await report(mk(49))).error, 'bad_request')
  assert.deepEqual(await stored(), [])
  assert.deepEqual(await report(mk(48)), { ok: true, saved: 48 })
  assert.equal((await stored()).length, 48)
  // 48 筆全壞：dropped_reasons 最多 48 個
  const all = await report(Array.from({ length: 48 }, () => null))
  assert.deepEqual([all.saved, all.dropped, all.dropped_reasons.length], [0, 48, 48])
})

test('實跑：套回復檔後回到整批拒絕，好的回報照常', { skip }, async () => {
  const { report, stored } = await boot('down')
  const r = await report([row(1), row(2, { rounds: -1 })])
  assert.equal(r.error, 'bad_request')
  assert.deepEqual(await stored(), [])
  assert.deepEqual(await report([row(1)]), { ok: true, saved: 1 })
})

closeAtEnd()
