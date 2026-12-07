// #2903 第 1 張：夥伴編號改由後台發——要號函式 asn_relay_partner_claim（20261208100000_partner_claim.sql）
// 靜態：只新增一張表一支函式、回復檔乾淨。實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, count, sync, PC, PC2, OTHER, P, S, read, files, skip } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261208100000_partner_claim.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const K1 = 'a'.repeat(32)
const K2 = 'b'.repeat(32)
const claim = (db, key, node = PC, engine = null, model = null) =>
  one(db, `public.asn_relay_partner_claim($1, $2, $3, $4)`, [node, key, engine, model])
const dbAt = () => boot(f => f <= F)

test('靜態：版本號沒撞；只新增一張表、一支函式；沒有動既有資料或函式；回復檔只刪這兩樣', () => {
  assert.equal(files.filter(f => f.startsWith('20261208100000_')).length, 1)
  const c = code(mig)
  assert.equal(c.match(/create table /gi).length, 1)
  assert.equal(c.match(/create or replace function /gi).length, 1)
  assert.doesNotMatch(c, /\b(drop|truncate|delete from|update relay|alter table relay\.(partners|nodes))\b/i)
  assert.match(c, /revoke all on function public\.asn_relay_partner_claim\(text, text, text, text\) from public, anon, authenticated;/)
  assert.match(c, /grant execute on function public\.asn_relay_partner_claim\(text, text, text, text\) to service_role;/)
  assert.match(c, /security definer/)
  assert.match(c, /set search_path to ''/)
  assert.deepEqual(code(down).match(/^drop .*$/gim), [
    'drop function if exists public.asn_relay_partner_claim(text, text, text, text);',
    'drop table if exists relay.partner_claims;',
  ])
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
})

test('要號：發出 p_ 加 20 個小寫十六進位字元的編號；夥伴列只有節點、租戶與引擎，沒有名字與對話', { skip }, async () => {
  const db = await dbAt()
  const r = await claim(db, K1, PC, 'claude', 'opus')
  assert.equal(r.ok, true)
  assert.equal(r.existing, false)
  assert.match(r.partner_id, /^p_[0-9a-f]{20}$/)
  const [p] = await rows(db, `select * from relay.partners where partner_id = $1`, [r.partner_id])
  assert.equal(p.node, PC)
  assert.equal(p.current_name, null)
  assert.equal(p.current_session, null)
  assert.equal(p.engine, 'claude')
  assert.equal(p.model, 'opus')
  assert.ok(p.tenant_id)
})

test('重送：同一把鍵再要＝同一個編號、不多一列夥伴（回應遺失的情況）', { skip }, async () => {
  const db = await dbAt()
  const a = await claim(db, K1)
  const before = await count(db)
  const b = await claim(db, K1)
  assert.equal(b.partner_id, a.partner_id)
  assert.equal(b.existing, true)
  assert.equal(await count(db), before)
  assert.equal((await rows(db, `select count(*)::int c from relay.partner_claims`))[0].c, 1)
})

test('兩把不同的鍵＝兩個不同的編號；同一把鍵在不同節點互不相干', { skip }, async () => {
  const db = await dbAt()
  const a = await claim(db, K1, PC)
  const b = await claim(db, K2, PC)
  const c = await claim(db, K1, PC2)
  assert.equal(new Set([a.partner_id, b.partner_id, c.partner_id]).size, 3)
})

test('鍵與欄位不合格式：鍵不合回 bad_request 且什麼都沒建；引擎／模型不合只當沒帶', { skip }, async () => {
  const db = await dbAt()
  for (const bad of [null, '', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), 'g'.repeat(32)]) {
    assert.deepEqual(await claim(db, bad), { error: 'bad_request' }, String(bad))
  }
  assert.equal(await count(db), 0)
  const r = await claim(db, K1, PC, 'Bad Engine', 'm'.repeat(61))
  const [p] = await rows(db, `select engine, model from relay.partners where partner_id = $1`, [r.partner_id])
  assert.deepEqual(p, { engine: null, model: null })
  assert.deepEqual(await claim(db, K2, 'nonexistent'), { error: 'not_found' })
})

test('要到的編號：夥伴清單看不到（沒有名字），第一次用它上報視窗時補上名字與對話，仍是同一位', { skip }, async () => {
  const db = await dbAt()
  const r = await claim(db, K1, PC, 'claude')
  const listed = await rows(db, `select partner_id from relay.partners where node = $1 and current_name is not null`, [PC])
  assert.deepEqual(listed, [])
  const out = await sync(db, [{ name: '新夥伴', session_id: S(1), engine: 'claude', partner_id: r.partner_id }])
  assert.equal(out.partners[0].partner_id, r.partner_id)
  const [p] = await rows(db, `select current_name, current_session from relay.partners where partner_id = $1`, [r.partner_id])
  assert.deepEqual(p, { current_name: '新夥伴', current_session: S(1) })
  assert.equal(await count(db), 1)
})

test('舊版相容：要號之後，舊版電腦自己發的編號照樣被收下（不動 partner_sync）', { skip }, async () => {
  const db = await dbAt()
  await claim(db, K1)
  const out = await sync(db, [{ name: '舊版', session_id: S(2), partner_id: P(7) }])
  assert.equal(out.partners[0].partner_id, P(7))
})

test('權限：一般角色不能直接呼叫要號函式（只有 service_role）', { skip }, async () => {
  const db = await dbAt()
  const r = await rows(db, `select has_function_privilege('anon', 'public.asn_relay_partner_claim(text,text,text,text)', 'execute') a,
    has_function_privilege('authenticated', 'public.asn_relay_partner_claim(text,text,text,text)', 'execute') b,
    has_function_privilege('service_role', 'public.asn_relay_partner_claim(text,text,text,text)', 'execute') c`)
  assert.deepEqual(r[0], { a: false, b: false, c: true })
})

test('要號對照表：列級安全開著，anon／authenticated 沒有任何表權限；migration 沒有替 service_role 另外授權', { skip }, async () => {
  const db = await dbAt()
  const [t] = await rows(db, `select relrowsecurity from pg_class where oid = 'relay.partner_claims'::regclass`)
  assert.equal(t.relrowsecurity, true)
  for (const role of ['anon', 'authenticated']) {
    for (const priv of ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) {
      const [r] = await rows(db, `select has_table_privilege($1, 'relay.partner_claims', $2) ok`, [role, priv])
      assert.equal(r.ok, false, `${role} ${priv}`)
    }
  }
  // migration 的寫法：只對 public、anon、authenticated 收回，沒有任何 grant；資料只經 service_role 執行的函式存取
  assert.match(code(mig), /revoke all on relay\.partner_claims from public, anon, authenticated;/)
  assert.doesNotMatch(code(mig), /grant [^;]* on (table )?relay\.partner_claims/i)
})

test('回復檔：套用後再回復，表與函式都不在；要過的夥伴列留著', { skip }, async () => {
  const db = await dbAt()
  const r = await claim(db, K1)
  await db.exec(down)
  assert.equal((await rows(db, `select to_regclass('relay.partner_claims') t`))[0].t, null)
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname = 'asn_relay_partner_claim'`))[0].c, 0)
  assert.equal((await rows(db, `select count(*)::int c from relay.partners where partner_id = $1`, [r.partner_id]))[0].c, 1)
})
