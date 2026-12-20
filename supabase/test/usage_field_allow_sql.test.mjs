import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, P, S } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261221200000_usage_field_allow.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const doc = readFileSync(new URL('../../docs/design/USAGE-VENDORS.md', import.meta.url), 'utf8')
const boot = () => bootBase(f => f <= F)
const bootOld = () => bootBase(f => f < F)
const put = (db, list, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, JSON.stringify(list)])
const u = (session_id, extra = {}) => ({ session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, compact_limit: 4, custom_config: false, age_s: 30, ...extra })
const usageOf = (db, pid = P(1)) => one(db, `relay.partner_usage_json($1)`, [pid])
const withEngine = async (db, engine) => {
  await sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1), ...(engine ? { engine } : {}) }])
  await put(db, [u(S(1))])
}
const OPTIONAL = ['cache_read', 'sub', 'compact', 'compact_limit', 'custom_config']
const ALWAYS = ['here', 'before', 'age_s', 'device', 'total', 'first_at', 'since_at', 'since_total']
const keysOf = o => Object.keys(o).sort()

test('靜態：一張新表、只重寫一支函式、回復檔還原函式並拿掉表、沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith('20261221200000_')).length, 1)
  assert.match(mig, /create table if not exists relay\.usage_field_allow/)
  assert.match(mig, /enable row level security/)
  assert.match(mig, /revoke all on relay\.usage_field_allow from public, anon, authenticated/)
  assert.equal([...mig.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]).join(','), 'relay.partner_usage_json')
  for (const sql of [mig, down]) assert.doesNotMatch(sql, /--/)
  assert.doesNotMatch(mig, /\b(delete|truncate|drop)\b/i)
  assert.ok(down.indexOf('drop table if exists relay.usage_field_allow') > down.lastIndexOf('create or replace function'))
})

test('靜態：遷移的初始資料與文件寫的一致', () => {
  const seeded = {}
  for (const m of mig.matchAll(/\('([a-z]+)', '([a-z_]+)'\)/g)) (seeded[m[1]] ||= []).push(m[2])
  assert.deepEqual(Object.keys(seeded).sort(), ['claude', 'codex', 'pi'])
  assert.deepEqual(seeded.claude.sort(), [...OPTIONAL].sort())
  for (const e of ['codex', 'pi']) assert.deepEqual(seeded[e].sort(), ['cache_read', 'custom_config', 'sub'])
  assert.match(doc, /relay\.usage_field_allow/)
  for (const f of [...OPTIONAL, ...ALWAYS]) assert.ok(doc.includes(`\`${f}\``), f)
  assert.ok(mig.includes("array['cache_read', 'sub', 'compact', 'compact_limit', 'custom_config']"))
})

test('實跑：claude 五個可缺欄位都帶', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'claude')
  const r = await usageOf(db)
  assert.deepEqual(keysOf(r), [...ALWAYS, ...OPTIONAL].sort())
  assert.equal(r.compact, 2)
  assert.equal(r.compact_limit, 4)
})

test('實跑：codex 不帶 compact 與 compact_limit，仍帶 cache_read；必送欄位都在（沒有 compact_none 旗標也一樣）', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'codex')
  const r = await usageOf(db)
  assert.equal('compact' in r, false)
  assert.equal('compact_limit' in r, false)
  assert.equal(r.cache_read, 5000)
  assert.ok('sub' in r && 'custom_config' in r)
  for (const k of ALWAYS) assert.ok(k in r, k)
  assert.equal(r.total, 1200)
})

test('實跑：pi 與 codex 同一組放行', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'pi')
  assert.deepEqual(keysOf(await usageOf(db)), [...ALWAYS, 'cache_read', 'sub', 'custom_config'].sort())
})

test('實跑：表上沒有列的廠牌與廠牌不明，全部放行', { skip }, async () => {
  for (const engine of ['acp', 'newbrand', null]) {
    const db = await boot()
    await withEngine(db, engine)
    assert.deepEqual(keysOf(await usageOf(db)), [...ALWAYS, ...OPTIONAL].sort(), String(engine))
  }
})

test('實跑：資料表真的在放行：刪一列欄位就消失、補回來就回來', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'claude')
  await db.exec(`delete from relay.usage_field_allow where engine = 'claude' and field = 'sub'`)
  const r = await usageOf(db)
  assert.equal('sub' in r, false)
  assert.equal('compact' in r, true)
  await db.exec(`insert into relay.usage_field_allow values ('claude', 'sub')`)
  assert.equal('sub' in (await usageOf(db)), true)
  await db.exec(`delete from relay.usage_field_allow where engine = 'claude'`)
  assert.deepEqual(keysOf(await usageOf(db)), [...ALWAYS, ...OPTIONAL].sort())
  await db.exec(`insert into relay.usage_field_allow values ('claude', 'compact')`)
  assert.deepEqual(keysOf(await usageOf(db)), [...ALWAYS, 'compact'].sort())
})

test('實跑：新廠牌只要在表上加列就生效，函式不用改', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'acp')
  await db.exec(`insert into relay.usage_field_allow values ('acp', 'cache_read')`)
  assert.deepEqual(keysOf(await usageOf(db)), [...ALWAYS, 'cache_read'].sort())
})

test('實跑：橋送 compact_none 旗標仍有效，與表取聯集', { skip }, async () => {
  const db = await boot()
  await sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1), engine: 'claude' }])
  const { compact: _c, ...noneRow } = u(S(1), { compact_none: true })
  await put(db, [noneRow])
  const r = await usageOf(db)
  assert.equal('compact' in r, false)
  assert.equal('compact_limit' in r, false)
  assert.equal('cache_read' in r, true)
})

test('實跑：舊版列（不帶旗標、也沒有 engine）行為不變', { skip }, async () => {
  const db = await boot()
  await withEngine(db, null)
  const r = await usageOf(db)
  assert.equal(r.compact, 2)
  assert.equal(r.compact_limit, 4)
})

test('實跑：舊程式（沒有這張表）codex 照舊帶 compact（驗證新測試在舊程式上會紅）', { skip }, async () => {
  const db = await bootOld()
  await withEngine(db, 'codex')
  assert.equal('compact' in (await usageOf(db)), true)
})

test('實跑：資料表對 anon 與 authenticated 沒有任何權限', { skip }, async () => {
  const db = await boot()
  for (const role of ['anon', 'authenticated']) {
    for (const priv of ['select', 'insert', 'update', 'delete']) {
      const [x] = await rows(db, `select has_table_privilege($1, 'relay.usage_field_allow', $2) as ok`, [role, priv])
      assert.equal(x.ok, false, `${role} ${priv}`)
    }
  }
  const [rls] = await rows(db, `select relrowsecurity as on from pg_class where oid = 'relay.usage_field_allow'::regclass`)
  assert.equal(rls.on, true)
})

test('實跑：表只收約定的欄位與廠牌名格式', { skip }, async () => {
  const db = await boot()
  await assert.rejects(db.exec(`insert into relay.usage_field_allow values ('claude', 'total')`))
  await assert.rejects(db.exec(`insert into relay.usage_field_allow values ('Bad Name', 'sub')`))
})

test('實跑：回復檔套得上：函式還原、表拿掉；再套新版也可以', { skip }, async () => {
  const db = await boot()
  await withEngine(db, 'codex')
  assert.equal('compact' in (await usageOf(db)), false)
  await db.exec(down)
  assert.equal('compact' in (await usageOf(db)), true)
  assert.equal((await rows(db, `select count(*)::int c from information_schema.tables where table_schema = 'relay' and table_name = 'usage_field_allow'`))[0].c, 0)
  await db.exec(mig)
  assert.equal('compact' in (await usageOf(db)), false)
})
