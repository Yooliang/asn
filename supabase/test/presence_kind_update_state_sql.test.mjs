import { closeAtEnd } from './_pglite_close.mjs'
import { boot as bootBase, files, read, skip, T1, PC, PC2 } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261221500000_presence_kind_update_state.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const OLD = '20261216040000_device_versions.sql'
const boot = () => bootBase(f => f <= F)

const put = (db, node, win, extra = {}) =>
  db.query(`select public.asn_relay_asn_presence_set($1, $2, $3, $4, null, null, $5, $6) r`, [node, win, '0.3.52', 'online', extra.kind ?? null, extra.state ?? null])
const asnRows = async (db, node = PC) => (await db.query(`select public.asn_relay_list($1::uuid) r`, [T1])).rows[0].r.find(m => m.id === node).asn
const latest = async db => (await db.query(`select public.asn_relay_latest_version() r`)).rows[0].r
const release = (db, v) => db.query(`insert into public.asn_site_releases (version, released_on, items) values ($1, current_date, array['x'])`, [v])

test('靜態：只加兩欄與兩個檢查式、舊簽章 drop、新簽章只給 service_role、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith('20261221500000_')).length, 1)
  for (const sql of [mig, down]) {
    assert.doesNotMatch(sql, /--/)
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated|public)/)
  }
  assert.match(mig, /drop function if exists public\.asn_relay_asn_presence_set\(text, text, text, text, text, boolean\);/)
  assert.match(mig, /grant execute on function public\.asn_relay_asn_presence_set\(text, text, text, text, text, boolean, text, text\) to service_role;/)
  assert.match(mig, /grant execute on function public\.asn_relay_latest_version\(\) to service_role;/)
  assert.deepEqual([...mig.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]).sort(), ['public.asn_relay_asn_presence_set', 'public.asn_relay_latest_version', 'public.asn_relay_list'])
  assert.match(down, /drop function if exists public\.asn_relay_asn_presence_set\(text, text, text, text, text, boolean, text, text\);/)
  assert.match(down, /drop column if exists kind;/)
  assert.match(down, /drop column if exists update_state;/)
})

test('靜態：回復檔裡的兩支函式與上一版逐字相同', () => {
  const old = read(OLD)
  const body = (sql, name) => sql.match(new RegExp(`function public\\.${name}\\([\\s\\S]*?\\$function\\$;`, 'i'))[0]
  assert.equal(body(down, 'asn_relay_asn_presence_set'), body(old, 'asn_relay_asn_presence_set'))
  assert.equal(body(down, 'asn_relay_list').replace(/^create or replace/i, ''), body(old, 'asn_relay_list').replace(/^create or replace/i, ''))
})

test('靜態：新定義與上一版的差異只有 kind 與 update_state', () => {
  const old = read(OLD)
  const body = (sql, name) => sql.match(new RegExp(`function public\\.${name}\\([\\s\\S]*?\\$function\\$;`, 'i'))[0]
  const strip = s => s.replace(/,\s*p_kind text default null, p_update_state text default null/, '')
    .replace(/, fg_at, kind, update_state\)/, ', fg_at)')
    .replace(/,\n\s+case when p_kind in[^\n]*\n\s+case when p_update_state in[^\n]*\n/, ')\n')
    .replace(/,\n\s+kind = excluded\.kind, update_state = excluded\.update_state/, '')
    .replace(/, 'kind', p\.kind, 'update_state', p\.update_state\)/, ')')
  const norm = s => s.replace(/\s+/g, ' ').replace(/ \)/g, ')').replace(/\( /g, '(')
  assert.equal(norm(strip(body(mig, 'asn_relay_asn_presence_set'))).replace(/\(\s*\)/g, ''), norm(body(old, 'asn_relay_asn_presence_set')).replace(/\(\s*\)/g, ''))
  assert.equal(norm(strip(body(mig, 'asn_relay_list'))), norm(body(old, 'asn_relay_list')))
})

test('實跑：帶 kind 與 update_state 寫進去、名單的 asn 列帶出來', { skip }, async () => {
  const db = await boot()
  await put(db, PC, '雲端甲', { kind: 'muse', state: 'available' })
  const [a] = await asnRows(db)
  assert.equal(a.kind, 'muse')
  assert.equal(a.update_state, 'available')
})

test('實跑：這次沒帶就清成空；舊參數（五個）的呼叫照常、兩欄是空', { skip }, async () => {
  const db = await boot()
  await put(db, PC, '雲端甲', { kind: 'cloud-agent-node', state: 'current' })
  await put(db, PC, '雲端甲')
  assert.equal((await asnRows(db))[0].kind, null)
  assert.equal((await asnRows(db))[0].update_state, null)
  await db.query(`select public.asn_relay_asn_presence_set($1, $2, $3, $4, null) r`, [PC2, '電腦甲', '0.3.52', 'online'])
  const [old] = await asnRows(db, PC2)
  assert.equal(old.version, '0.3.52')
  assert.equal(old.kind, null)
})

test('實跑：不在白名單的值不寫進去（當沒帶），直接塞壞值被檢查式擋下', { skip }, async () => {
  const db = await boot()
  await put(db, PC, '雲端甲', { kind: 'hacker', state: 'rolling' })
  const a = (await asnRows(db))[0]
  assert.equal(a.kind, null)
  assert.equal(a.update_state, null)
  await assert.rejects(db.query(`update relay.asn_presence set kind = 'x' where node = $1`, [PC]))
  await assert.rejects(db.query(`update relay.asn_presence set update_state = 'x' where node = $1`, [PC]))
})

test('實跑：最新版取發版表最高的主版號，數值排序（0.3.10 大於 0.3.9）；沒有列是空', { skip }, async () => {
  const db = await boot()
  assert.ok(await latest(db), '遷移鏈種的官網發版資料還在，函式有取到')
  await db.query(`delete from public.asn_site_releases`)
  assert.equal(await latest(db), null)
  await release(db, '0.3.9')
  assert.equal(await latest(db), '0.3.9')
  await release(db, '0.3.10')
  await release(db, '0.2.99')
  assert.equal(await latest(db), '0.3.10')
  await release(db, '1.0.0')
  assert.equal(await latest(db), '1.0.0')
})

test('實跑：公開角色不能呼叫最新版與寫入函式', { skip }, async () => {
  const db = await boot()
  for (const role of ['anon', 'authenticated']) {
    for (const f of ['public.asn_relay_latest_version()', 'public.asn_relay_asn_presence_set(text, text, text, text, text, boolean, text, text)']) {
      assert.equal((await db.query(`select has_function_privilege('${role}', '${f}', 'execute') v`)).rows[0].v, false, `${role} ${f}`)
    }
  }
})

test('實跑：回復檔套得上，舊簽章回來、兩欄拿掉；再套新版也可以', { skip }, async () => {
  const db = await boot()
  await put(db, PC, '雲端甲', { kind: 'muse', state: 'current' })
  await db.exec(down)
  assert.equal((await db.query(`select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'asn_presence' and column_name in ('kind', 'update_state')`)).rows[0].c, 0)
  await db.query(`select public.asn_relay_asn_presence_set($1, $2, $3, $4, null, null) r`, [PC2, '電腦乙', '0.3.52', 'online'])
  assert.equal('kind' in (await asnRows(db, PC2))[0], false)
  await db.exec(mig)
  await put(db, PC2, '雲端乙', { kind: 'muse' })
  assert.equal((await asnRows(db, PC2)).filter(r => r.kind === 'muse').length, 1)
})
