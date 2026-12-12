import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { boot as bootBase, one, rows, sync, read, files, skip, PC, PC2, P, S, T1 } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261214010000_usage_custom_flag.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const squash = sql => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
const body = (sql, name) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 5) + 11)
}
const JSON_FN = 'relay.partner_usage_json'
const PUT = 'public.asn_relay_partner_usage_put'
const FNS = [JSON_FN, PUT]
const previous = fn => read(files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${fn}(`)).at(-1))
const prevFn = fn => squash(body(previous(fn), fn))
const nowFn = fn => squash(body(mig, fn))

const boot = () => bootBase(f => f <= F)
const bootOld = () => bootBase(f => f < F)
const put = (db, list, node = PC) => one(db, `public.asn_relay_partner_usage_put($1, $2::jsonb)`, [node, JSON.stringify(list)])
const u = (session_id, extra = {}) => ({ session_id, new_tokens: 1000, output_tokens: 200, cache_read_tokens: 5000, sub_tokens: 300, compact: 2, age_s: 30, ...extra })
const noCompact = (session_id, extra = {}) => { const { compact: _c, ...r } = u(session_id, extra); return r }
const usageOf = (db, pid = P(1)) => one(db, `relay.partner_usage_json($1)`, [pid])
const stored = async (db, sess) => (await rows(db, `select usage_new, usage_compact, usage_custom_config, usage_seen_at::text seen from relay.partner_sessions where session_id = $1`, [sess]))[0]
const listUsage = async (db, pid = P(1), node = PC) => {
  const m = (await one(db, `public.asn_relay_list($1::uuid)`, [T1])).find(x => x.id === node)
  return [...m.agents, ...m.offline_agents].find(a => a.partner_id === pid)?.usage
}
const withPartner = async db => {
  await sync(db, [{ name: '甲', session_id: S(1), partner_id: P(1) }])
  await sync(db, [{ name: '乙', session_id: S(9), partner_id: P(9) }], PC2)
}

test('靜態：版本號不撞；只加一個可空欄位、只重寫兩支函式、不刪資料；權限照舊；單一交易；沒有註釋', () => {
  assert.equal(files.filter(f => f.startsWith('20261214010000_')).length, 1)
  assert.ok(files.indexOf(F) > files.indexOf('20261211150000_usage_archive.sql'))
  const c = squash(mig)
  assert.deepEqual([...c.matchAll(/add column if not exists (\w+) (\w+)/g)].map(m => `${m[1]} ${m[2]}`), ['usage_custom_config boolean'])
  assert.deepEqual([...c.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]), FNS)
  assert.doesNotMatch(c, /drop |truncate|delete from|grant [^;]*to (anon|authenticated|public)|create trigger/)
  for (const sql of [mig, down]) {
    assert.equal((sql.match(/^begin;$/gm) ?? []).length, 1)
    assert.equal((sql.match(/^commit;$/gm) ?? []).length, 1)
    assert.doesNotMatch(sql, /--/)
  }
  const acl = sql => squash(sql).match(/(revoke|grant) [^;]*;/g)
  assert.deepEqual(acl(down), acl(mig))
})

test('靜態：兩支函式和上一版只差這張要改的地方', () => {
  assert.equal(nowFn(JSON_FN).replace(", 'custom_config', c.usage_custom_config", ''), prevFn(JSON_FN))
  const back = nowFn(PUT)
    .replace(' v_custom boolean;', '')
    .replace("when coalesce(jsonb_typeof(m->'compact'), 'null') not in ('null', 'number') then 'bad_compact' when jsonb_typeof(m->'compact') = 'number' and (m->>'compact')::numeric not between 0 and 100000 then 'bad_compact'",
      "when coalesce(jsonb_typeof(m->'compact'), '') <> 'number' or (m->>'compact')::numeric not between 0 and 100000 then 'bad_compact'")
    .replace("v_compact := case when jsonb_typeof(m->'compact') = 'number' then floor((m->>'compact')::numeric) end; v_custom := case when jsonb_typeof(m->'custom_config') = 'boolean' then (m->'custom_config')::boolean end;",
      "v_compact := floor((m->>'compact')::numeric);")
    .replace('usage_compact = coalesce(v_compact, s.usage_compact), usage_compact_limit = v_climit, usage_custom_config = coalesce(v_custom, s.usage_custom_config),', 'usage_compact = v_compact, usage_compact_limit = v_climit,')
    .replace('or (v_compact is not null and s.usage_compact is distinct from v_compact) or s.usage_compact_limit is distinct from v_climit or (v_custom is not null and s.usage_custom_config is distinct from v_custom));',
      'or s.usage_compact is distinct from v_compact or s.usage_compact_limit is distinct from v_climit);')
  assert.equal(back, prevFn(PUT))
})

test('靜態：回復檔把兩支函式換回上一版、最後才拿掉新欄位', () => {
  for (const fn of FNS) assert.equal(squash(body(down, fn)), prevFn(fn), fn)
  const c = squash(down)
  assert.ok(c.indexOf('drop column if exists usage_custom_config') > c.lastIndexOf('create or replace function'))
  assert.equal(c.split('drop ').length - 1, 1)
})

test('實跑：缺壓縮次數的列照寫 token、壓縮次數保留舊值；沒有舊值就是空；null 與缺欄位一樣', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  assert.deepEqual(await put(db, [noCompact(S(1), { new_tokens: 111 })]), { ok: true, written: 1, unchanged: 0 })
  let s = await stored(db, S(1))
  assert.equal(Number(s.usage_new), 111)
  assert.equal(s.usage_compact, null, '從沒數過：空，不拿 0 充數')
  assert.equal((await usageOf(db)).here, 311)
  assert.equal((await usageOf(db)).compact, null)
  await put(db, [u(S(1), { new_tokens: 222, compact: 3 })])
  await put(db, [u(S(1), { new_tokens: 333, compact: null })])
  s = await stored(db, S(1))
  assert.equal(Number(s.usage_new), 333)
  assert.equal(s.usage_compact, 3, '這次不知道壓縮次數：保留上次的 3')
  assert.equal((await listUsage(db)).compact, 3)
})

test('實跑：缺壓縮次數、其他數字也沒變：不重寫；壞的壓縮次數照舊丟那一列', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1), { compact: 4 })])
  const t0 = (await stored(db, S(1))).seen
  assert.deepEqual(await put(db, [noCompact(S(1))]), { ok: true, written: 0, unchanged: 1 })
  assert.equal((await stored(db, S(1))).seen, t0)
  const r = await put(db, [u(S(1), { compact: -1 }), u(S(1), { compact: 100001 }), u(S(1), { compact: '2' }), u(S(1), { compact: true })])
  assert.deepEqual(r.dropped_reasons, ['bad_compact', 'bad_compact', 'bad_compact', 'bad_compact'])
  assert.equal((await stored(db, S(1))).usage_compact, 4)
})

test('實跑：舊程式上缺壓縮次數的列整列被丟（驗證新測試在舊程式上會紅）', { skip }, async () => {
  const db = await bootOld()
  await withPartner(db)
  const r = await put(db, [noCompact(S(1))])
  assert.deepEqual(r.dropped_reasons, ['bad_compact'])
  assert.equal((await rows(db, `select usage_at from relay.partner_sessions where session_id = $1`, [S(1)]))[0].usage_at, null)
})

test('實跑：自訂設定資料夾旗標存進對話列、名單帶出 custom_config；舊電腦端從沒帶過＝空；這輪沒帶就保留舊值', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1))])
  assert.equal((await stored(db, S(1))).usage_custom_config, null, '從沒帶過旗標：空')
  assert.deepEqual(await put(db, [u(S(1), { custom_config: true })]), { ok: true, written: 1, unchanged: 0 })
  assert.equal((await stored(db, S(1))).usage_custom_config, true)
  assert.equal((await listUsage(db)).custom_config, true)
  assert.deepEqual(await put(db, [u(S(1))]), { ok: true, written: 0, unchanged: 1 }, '只少了旗標、其他一樣：不算有變')
  await put(db, [u(S(1), { new_tokens: 444 })])
  assert.equal((await stored(db, S(1))).usage_custom_config, true, '這輪沒帶旗標（電腦還沒掃描）：保留原本的 true，不清成空')
  assert.equal((await listUsage(db)).custom_config, true)
  await put(db, [u(S(1), { custom_config: false })])
  assert.equal((await stored(db, S(1))).usage_custom_config, false, '明確送 false：照改')
  assert.equal((await listUsage(db)).custom_config, false)
  await put(db, [u(S(1), { custom_config: 'true' })])
  assert.equal((await stored(db, S(1))).usage_custom_config, false, '不是布林＝當成沒帶，保留舊值')
  assert.equal((await listUsage(db, P(9), PC2)), undefined, '別台沒用量的夥伴不受影響')
})

test('實跑：舊程式的名單沒有 custom_config（驗證新測試在舊程式上會紅）', { skip }, async () => {
  const db = await bootOld()
  await withPartner(db)
  await put(db, [u(S(1), { custom_config: true })])
  assert.equal('custom_config' in (await listUsage(db)), false)
})

test('實跑：回復檔套得上、換回舊行為、欄位拿掉；再套新的兩次也可以', { skip }, async () => {
  const db = await boot()
  await withPartner(db)
  await put(db, [u(S(1), { custom_config: true })])
  await db.exec(down)
  assert.equal('custom_config' in (await usageOf(db)), false)
  assert.deepEqual((await put(db, [noCompact(S(1))])).dropped_reasons, ['bad_compact'])
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'partner_sessions' and column_name = 'usage_custom_config'`))[0].c, 0)
  await db.exec(mig)
  await db.exec(mig)
  await put(db, [u(S(1), { custom_config: true, new_tokens: 5 })])
  assert.equal((await usageOf(db)).custom_config, true)
})
