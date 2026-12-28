// #2903 第 3 張後台：手機開新夥伴時，後台把夥伴編號預留在開窗請求列（relay.launches.partner_id），不寫夥伴表。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈。
import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, count, sync, PC, PC2, U1, T1, P, S, read, files, skip } from './_partner_sync_boot.mjs'

closeAtEnd()
const F = '20261208120000_launch_partner_id.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const RE = /^p_[0-9a-f]{20}$/
const LAUNCHER = {
  profiles: [{ id: 'claude', engine: 'claude', mode: 'window' }, { id: 'pi', engine: 'pi', mode: 'window' }, { id: 'grok', engine: 'acp', mode: 'background' }, { id: 'noeng', mode: 'window' }],
  cwd_allow: ['C:/x'], launch_model: true, max_per_hour: 200,
}
// 後台目前最新的開窗函式本體（20261126110000 與 20261123120000 的原文，用來比對回復檔）
const fnBody = (text, name, args) => {
  const m = new RegExp(`create or replace function ${name.replace('.', '\\.')}\\(${args}.*?\\$function\\$;`, 'is').exec(text)
  assert.ok(m, name)
  return m[0]
}
const bodyOf = s => s.slice(s.indexOf('AS $function$'))

async function setup(include = () => true) {
  const db = await boot(include)
  await db.query(`update relay.nodes set launcher = $1::jsonb where id = $2`, [JSON.stringify(LAUNCHER), PC])
  const launch = async (name, { profile = 'claude', pp = null, pm = null } = {}) =>
    one(db, `public.asn_relay_launch($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [PC2, PC, profile, name, 'C:/x', null, U1, pp, pm, null])
  const pending = async () => one(db, `public.asn_relay_launch_pending($1)`, [PC])
  const counts = async () => (await rows(db, `select (select count(*)::int from relay.partners) p, (select count(*)::int from relay.partner_claims) c`))[0]
  return { db, launch, pending, counts }
}

test('靜態：版本號沒撞；只改 10 參數開窗與取件兩支函式；不寫夥伴表；回復檔移除欄位、約束、索引', () => {
  assert.equal(files.filter(f => f.startsWith('20261208120000_')).length, 1)
  const c = code(mig)
  assert.equal(c.match(/create or replace function /gi).length, 2)
  assert.doesNotMatch(c, /\b(drop (table|column|function)|truncate|delete from|insert into relay\.partners|insert into relay\.partner_claims|update relay\.partner)/i)
  assert.match(c, /partner_id ~ '\^p_\[0-9a-f\]\{20\}\$'/)
  assert.match(c, /create unique index if not exists launches_partner_id_uidx on relay\.launches \(partner_id\) where partner_id is not null;/)
  assert.match(code(down), /alter table relay\.launches drop column if exists partner_id;/)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
})

test('靜態：預留迴圈要三張表都查過（夥伴、開窗請求、要號對照）才收編號，且只預留引擎是 claude 的', () => {
  const loop = code(mig).match(/loop[\s\S]*?end loop;/i)[0]
  for (const t of ['relay.partners', 'relay.launches', 'relay.partner_claims']) assert.ok(loop.includes(`from ${t} where partner_id = v_pid`), t)
  assert.match(code(mig), /p->>'engine' = 'claude'/)
})

test('①開窗請求（claude）：回應與取件指令都帶合格式的編號；夥伴表與要號對照表一列都沒多', { skip }, async () => {
  const { launch, pending, counts } = await setup()
  const before = await counts()
  const r = await launch('新夥伴')
  assert.match(r.partner_id, RE)
  assert.ok(r.id && r.bell_topic)
  const got = await pending()
  assert.equal(got.length, 1)
  assert.equal(got[0].partner_id, r.partner_id)
  assert.equal(got[0].name, '新夥伴')
  assert.deepEqual(await counts(), before)
  assert.deepEqual(before, { p: 0, c: 0 })
})

test('②不是 claude、或看不出引擎：沒有編號（回應與取件指令都不帶這個鍵）', { skip }, async () => {
  const { launch, pending, db } = await setup()
  for (const [name, o] of [['a1', { profile: 'pi' }], ['a2', { profile: 'grok' }], ['a3', { profile: 'noeng' }], ['a4', { profile: 'pi', pp: 'openrouter', pm: 'x' }]]) {
    const r = await launch(name, o)
    assert.ok(r.id, name)
    assert.equal('partner_id' in r, false, name)
  }
  // claude profile 但經 pi 的提供者與模型：不預留
  assert.equal('partner_id' in (await launch('a5', { profile: 'claude', pp: 'a', pm: 'b' })), false)
  // 目標電腦的摘要沒有 profiles 的引擎欄（舊電腦）：不預留
  await db.query(`update relay.nodes set launcher = $1::jsonb where id = $2`, [JSON.stringify({ ...LAUNCHER, profiles: [{ id: 'claude' }] }), PC])
  assert.equal('partner_id' in (await launch('a6')), false)
  const got = await pending()
  assert.equal(got.length, 6)
  for (const g of got) assert.equal('partner_id' in g, false, g.name)
  assert.equal((await rows(db, `select count(*)::int c from relay.launches where partner_id is not null`))[0].c, 0)
})

test('③預留的編號不撞：連開 30 筆都互不相同，也不在夥伴、開窗請求、要號對照三處（已有的編號先放好）', { skip }, async () => {
  const { db, launch } = await setup()
  const claimed = await one(db, `public.asn_relay_partner_claim($1, $2)`, [PC, 'a'.repeat(32)])
  await db.query(`insert into relay.partners (partner_id, tenant_id, node, current_name) values ($1, $2, $3, '舊夥伴')`, [P(1), T1, PC])
  const seen = new Set()
  for (let i = 0; i < 30; i++) {
    const r = await launch(`n${i}`)
    assert.match(r.partner_id, RE)
    assert.ok(!seen.has(r.partner_id), '兩筆開窗請求不會拿到同一個編號')
    seen.add(r.partner_id)
  }
  assert.ok(!seen.has(P(1)) && !seen.has(claimed.partner_id))
  for (const t of ['relay.partners']) assert.equal((await rows(db, `select count(*)::int c from ${t} where partner_id = any($1)`, [[...seen]]))[0].c, 0)
  assert.equal((await rows(db, `select count(*)::int c from relay.partner_claims where partner_id = any($1)`, [[...seen]]))[0].c, 0)
  assert.equal((await rows(db, `select count(distinct partner_id)::int c from relay.launches`))[0].c, 30)
  // 表本身也擋：格式不合、重複的編號寫不進去
  const ins = pid => db.query(`insert into relay.launches (requested_by, node, profile, name, cwd, tenant_id, partner_id) values ($1, $1, 'claude', 'zz', 'C:/x', $3, $2)`, [PC, pid, T1])
  await assert.rejects(ins('p_XYZ'), /launches_partner_id_check/)
  await assert.rejects(ins([...seen][0]), /launches_partner_id_uidx/)
})

test('④開窗失敗與逾時：夥伴表仍是零列，名單與夥伴清單跟開窗前完全相同', { skip }, async () => {
  const { db, launch, pending, counts } = await setup()
  const view = async () => ({
    list: await one(db, `public.asn_relay_list($1::uuid)`, [T1]),
    partners: await one(db, `public.asn_relay_partner_list($1::uuid, $2)`, [U1, PC]),
  })
  const before = await view()
  // 失敗：電腦取走後回報 failed
  const a = await launch('失敗的')
  await pending()
  assert.deepEqual(await one(db, `public.asn_relay_launch_result($1, $2::uuid, 'failed', '開不起來', null)`, [PC, a.id]), { ok: true })
  // 逾時：沒人取，過了 2 分鐘，下一次取件把它標成 failed
  const b = await launch('逾時的')
  await db.query(`update relay.launches set created_at = now() - interval '3 minutes' where id = $1`, [b.id])
  assert.deepEqual(await pending(), [])
  const st = await rows(db, `select name, status, partner_id from relay.launches order by name`)
  assert.deepEqual(st.map(r => [r.name, r.status]), [['失敗的', 'failed'], ['逾時的', 'failed']])
  assert.ok(st.every(r => RE.test(r.partner_id)), '編號只留在失敗的請求列上')
  assert.deepEqual(await counts(), { p: 0, c: 0 })
  assert.deepEqual(await view(), before)
})

test('⑤預留之後電腦第一次用這個編號上報視窗：建出夥伴，編號就是預留的，只有一列', { skip }, async () => {
  const { db, launch, pending } = await setup()
  const r = await launch('新夥伴')
  const [cmd] = await pending()
  assert.equal(await count(db), 0)
  const out = await sync(db, [{ name: cmd.name, session_id: S(1), engine: 'claude', partner_id: cmd.partner_id }])
  assert.equal(out.partners[0].partner_id, r.partner_id)
  assert.equal(await count(db), 1)
  const [p] = await rows(db, `select partner_id, node, current_name, current_session from relay.partners`)
  assert.deepEqual(p, { partner_id: r.partner_id, node: PC, current_name: '新夥伴', current_session: S(1) })
  // 再報一次還是同一列
  await sync(db, [{ name: cmd.name, session_id: S(1), engine: 'claude', partner_id: cmd.partner_id }])
  assert.equal(await count(db), 1)
})

test('⑥舊版電腦不理編號、自己發別的編號上報同名視窗：照舊收下，預留的編號保持沒人用', { skip }, async () => {
  const { db, launch, pending } = await setup()
  const r = await launch('舊電腦')
  await pending()
  const out = await sync(db, [{ name: '舊電腦', session_id: S(2), partner_id: P(7) }])
  assert.equal(out.partners[0].partner_id, P(7))
  assert.equal(await count(db), 1)
  assert.equal((await rows(db, `select count(*)::int c from relay.partners where partner_id = $1`, [r.partner_id]))[0].c, 0)
  assert.equal((await rows(db, `select count(*)::int c from relay.launches where partner_id = $1`, [r.partner_id]))[0].c, 1)
})

test('⑦回復檔：函式本體回到上一版（逐字）、欄位、約束、索引都不在；之後開窗照舊不帶編號', { skip }, async () => {
  const { db, launch } = await setup(f => f <= F)
  await launch('x1')
  await db.exec(down)
  const prev = read('20261126110000_launch_model.sql')
  const def = async sig => (await rows(db, `select pg_get_functiondef($1::regprocedure) d`, [sig]))[0].d
  const a10 = 'p_actor text, p_node text, p_profile text, p_name text, p_cwd text, p_first text, p_signed_user uuid, p_pi_provider text, p_pi_model text, p_model text\\)'
  assert.equal(bodyOf(fnBody(down, 'public.asn_relay_launch', a10)), bodyOf(fnBody(prev, 'public.asn_relay_launch', a10)))
  assert.equal(bodyOf(fnBody(down, 'public.asn_relay_launch_pending', 'p_node text')), bodyOf(fnBody(prev, 'public.asn_relay_launch_pending', 'p_node text')))
  // 資料庫裡實際的函式本體也等於上一版原文（去掉頭部的大小寫寫法差異）
  const norm = s => s.replace(/\s+/g, ' ').trim()
  const live10 = await def('public.asn_relay_launch(text,text,text,text,text,text,uuid,text,text,text)')
  assert.ok(norm(live10).includes(norm(bodyOf(fnBody(prev, 'public.asn_relay_launch', a10)).replace('AS $function$', '').replace(/\$function\$;$/, ''))))
  const livePending = await def('public.asn_relay_launch_pending(text)')
  assert.ok(norm(livePending).includes(norm(bodyOf(fnBody(prev, 'public.asn_relay_launch_pending', 'p_node text')).replace('AS $function$', '').replace(/\$function\$;$/, ''))))
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'launches' and column_name = 'partner_id'`))[0].c, 0)
  assert.equal((await rows(db, `select count(*)::int c from pg_indexes where indexname = 'launches_partner_id_uidx'`))[0].c, 0)
  assert.equal((await rows(db, `select count(*)::int c from pg_constraint where conname = 'launches_partner_id_check'`))[0].c, 0)
  const r = await launch('x2')
  assert.ok(r.id)
  assert.equal('partner_id' in r, false)
  // 權限沒掉：只有 service_role 能執行
  const can = async role => (await rows(db, `select has_function_privilege($1, 'public.asn_relay_launch(text,text,text,text,text,text,uuid,text,text,text)', 'execute') ok`, [role]))[0].ok
  assert.equal(await can('service_role'), true)
})

test('權限：開窗與取件函式的執行權限與上一版相同（只有 service_role）', { skip }, async () => {
  const { db } = await setup()
  for (const sig of ['public.asn_relay_launch(text,text,text,text,text,text,uuid,text,text,text,uuid)','public.asn_relay_launch_pending(text)']) {
    const r = (await rows(db, `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') b, has_function_privilege('service_role', $1, 'execute') c`, [sig]))[0]
    assert.deepEqual(r, { a: false, b: false, c: true }, sig)
  }
})
