import test from 'node:test'
import assert from 'node:assert/strict'
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, one, rows, count, PC, PC2, OTHER, U1, U2, T1, P, S, read, files, skip } from './_partner_sync_boot.mjs'
import { handlePartnerClaim, handlePartnerSync } from '../functions/_shared/partners.ts'
import { requestLaunch } from '../functions/_shared/launch.ts'

closeAtEnd()
const F = '20261226772000_partner_cap.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const FNS = ['public.asn_relay_partner_sync_core', 'public.asn_relay_partner_claim', 'public.asn_relay_launch', 'public.asn_relay_limit_set']
const LAUNCHER = { profiles: [{ id: 'claude', engine: 'claude', mode: 'window' }, { id: 'grok', engine: 'acp', mode: 'background' }], cwd_allow: ['C:/x'], launch_model: true, max_per_hour: 200 }
const RE = /^p_[0-9a-f]{20}$/

const noComments = sql => sql.split('\n').filter(l => !/^\s*--/.test(l)).map(l => l.replace(/ +--.*$/, '')).join('\n')
function fnText(sql, name) {
  const i = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(i >= 0, name)
  return noComments(sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length))
}
const TEN_ARGS = { 'public.asn_relay_launch': 'p_model text)' }
const previous = name => {
  const f = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`) && fnText(read(f), name).split('\n')[0].includes(TEN_ARGS[name] ?? '')).pop()
  return fnText(read(f), name)
}

test('#6721 靜態：回復檔還原四支函式的上一版（只少註釋）；新檔去掉加的那幾段就是上一版；沒有新表、不動夥伴資料', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.deepEqual([...mig.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]), ['relay.partner_cap', 'relay.partner_count', 'relay.partner_cap_hit', ...FNS])
  assert.deepEqual([...down.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]), FNS)
  for (const name of FNS) assert.equal(fnText(down, name), previous(name), name)
  for (const name of FNS.slice(0, 3)) {
    const old = previous(name).split('\n')
    const now = fnText(mig, name).split('\n')
    let i = 0
    for (const line of now) if (line === old[i]) i++
    assert.equal(i, old.length, `${name} 只加行，上一版的每一行都還在、順序不變`)
  }
  assert.doesNotMatch(mig, /create table|delete from relay\.partners|update relay\.launches|grant [^;]*to (anon|authenticated|public)/)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
  }
})

test('#6721 靜態：數人數前先拿帳號那把鎖；名單同步先拿它、再拿節點那把，兩台同時同步不會互等', () => {
  const body = fnText(mig, FNS[0])
  assert.ok(body.indexOf('relay.partner_cap_hit(p_node)') < body.indexOf("hashtext('partner_sync:'"))
  assert.ok(body.indexOf('relay.partner_cap_hit(p_node)') > 0)
  const hit = fnText(mig, 'relay.partner_cap_hit')
  const lock = hit.indexOf("pg_advisory_xact_lock(hashtext('partner_cap:'")
  assert.ok(lock > 0 && lock < hit.indexOf('relay.partner_count('), '先鎖帳號再數人數，幾台同時來也不會超過上限')
})

async function world(apply = true) {
  const db = await boot(f => f < F)
  if (apply) await db.exec(mig)
  await db.query('update relay.nodes set launcher = $1::jsonb where id = any($2)', [JSON.stringify(LAUNCHER), [PC, PC2, OTHER]])
  const rpc = async (fn, args) => {
    const keys = Object.keys(args)
    try {
      const vals = keys.map(k => (k === 'p_windows' ? JSON.stringify(args[k]) : args[k]))
      return { data: await one(db, `public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}${k === 'p_windows' ? '::jsonb' : ''}`).join(', ')})`, vals), error: null }
    } catch (error) { return { data: null, error } }
  }
  const set = async (value, user = null, key = 'partner_cap') => (await rpc('asn_relay_limit_set', { p_key: key, p_value: value, p_user: user })).data
  let keySeq = 0
  const claim = (node = PC, engine = 'claude', key = String(++keySeq).padStart(32, '0')) => handlePartnerClaim({ rpc }, { id: node }, { claim_key: key, engine })
  const rings = []
  const launch = (name, node = PC, profile = 'claude') => requestLaunch({ rpc, ring: async t => { rings.push(t) } }, PC2, { node, profile, name, cwd: 'C:/x' }, U1)
  const report = async (windows, node = PC) => {
    const r = await handlePartnerSync({ rpc }, { id: node }, { windows })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body
  }
  const names = async (node = PC) => (await rows(db, 'select current_name n from relay.partners where node = $1 and current_name is not null order by 1', [node])).map(r => r.n)
  const used = async (user = U1) => one(db, 'relay.partner_count($1)', [user])
  const archive = async (pid, on = true, node = PC) => {
    const r = await one(db, 'public.asn_relay_partner_archive($1, $2, $3, null, $4, $5)', [PC, U1, node, pid, on])
    assert.equal(r.ok, true, JSON.stringify(r))
  }
  return { db, set, claim, launch, report, names, used, archive, rings }
}
const win = n => ({ name: `甲${n}`, session_id: S(n), engine: 'claude', partner_id: P(n) })
const CAP = (used, cap) => ({ status: 409, body: { error: 'partner_cap', detail: 'AI 夥伴已達上限，請先封存用不到的夥伴', used, cap, scope: `${used}/${cap}` } })

test('#6721 沒設上限：同一串操作在套用前後的回應與資料完全相同，開 60 位都不擋', { skip }, async () => {
  const run = async apply => {
    const w = await world(apply)
    const out = []
    out.push(await w.report(Array.from({ length: 60 }, (_, i) => win(i + 1))))
    out.push(await w.report([{ name: '舊版', session_id: S(90) }], PC2))
    out.push(await w.report([win(1), { ...win(61), name: '甲2' }, { name: 'asn', engine: 'asn', partner_id: P(70) }]))
    const c = await w.claim()
    out.push([c.status, RE.test(c.body.partner_id), c.body.existing])
    const l = await w.launch('新的')
    out.push([l.status, RE.test(l.body.partner_id), Object.keys(l.body).sort()])
    out.push(await w.launch('新的'))
    out.push((await rows(w.db, 'select node, current_name, engine, current_session from relay.partners order by node, current_session, current_name nulls first')))
    out.push(await rows(w.db, 'select key, value from relay.site_limits order by key'))
    return JSON.parse(JSON.stringify(out, (k, v) => (typeof v === 'string' && RE.test(v) && !v.startsWith('p_00000') ? '新編號' : v)))
  }
  const [before, after] = [await run(false), await run(true)]
  assert.equal(before[0].partners.length, 60)
  assert.equal(before[4][0], 200)
  assert.deepEqual(after, before)
})

test('#6721 設了上限：名單同步裡舊的照常、新的那位略過、整批不失敗；多出來的不刪', { skip }, async () => {
  const w = await world()
  await w.report([win(1), win(2), win(3)])
  assert.deepEqual(await w.set(2, U1), { ok: true })
  const r = await w.report([{ ...win(1), name: '改名了' }, win(4), { ...win(2), session_id: S(22) }, { name: 'asn', engine: 'asn', partner_id: P(70) }, win(3)])
  assert.deepEqual(r.partners.map(p => p.name).sort(), ['asn', '改名了', '甲2', '甲3'].sort())
  assert.deepEqual(r.dropped, ['甲4'])
  assert.equal(r.refused, undefined)
  assert.deepEqual(await w.names(), ['asn', '改名了', '甲2', '甲3'].sort())
  assert.equal((await rows(w.db, 'select current_session s from relay.partners where partner_id = $1', [P(2)]))[0].s, S(22))
  assert.equal(await count(w.db), 4)
})

test('#6721 名單同步：被略過的新視窗跟舊夥伴同名時，舊夥伴的名字不讓出去', { skip }, async () => {
  const w = await world()
  await w.report([win(1)])
  await w.set(1, U1)
  assert.deepEqual((await w.report([{ ...win(9), name: '甲1' }])).dropped, ['甲1'])
  assert.deepEqual(await rows(w.db, 'select partner_id, current_name from relay.partners'), [{ partner_id: P(1), current_name: '甲1' }])
})

test('#6721 舊版電腦（整批不帶編號）的名單：認得的照常，新的略過', { skip }, async () => {
  const w = await world()
  const old = n => ({ name: `甲${n}`, session_id: S(n) })
  await w.report([old(1), old(2)])
  await w.set(2, U1)
  const r = await w.report([old(1), old(2), old(3)])
  assert.deepEqual([r.partners.map(p => p.name), r.dropped], [['甲1', '甲2'], ['甲3']])
})

test('#6721 要號：到上限就不發新的，回目前幾位與上限；同一把鍵重送照樣拿回原來的；ASN 自己的視窗不算也不擋', { skip }, async () => {
  const w = await world()
  await w.set(3, U1)
  await w.report([win(1)])
  const [a, b] = [await w.claim(PC, 'claude', 'a'.repeat(32)), await w.claim(PC2)]
  assert.deepEqual([a.status, b.status], [200, 200])
  assert.deepEqual(await w.claim(), CAP(3, 3))
  const again = await w.claim(PC, 'claude', 'a'.repeat(32))
  assert.deepEqual(again.body, { ok: true, partner_id: a.body.partner_id, existing: true })
  assert.equal((await w.claim(PC, 'asn')).status, 200)
  assert.equal(await w.used(), 3)
  const r = await w.report([win(1), { name: '乙', session_id: S(50), engine: 'claude', partner_id: a.body.partner_id }])
  assert.equal(r.partners.length, 2)
  assert.equal(await w.used(), 3)
  await w.db.query(`update relay.partner_claims set created_at = now() - interval '11 minutes'`)
  assert.equal(await w.used(), 2)
})

test('#6721 遠端開新夥伴：到上限就不開、不敲門鈴；預留了編號、正在開的也算一位；先前答應開的那一位照樣進名單', { skip }, async () => {
  const w = await world()
  await w.report([win(1), win(2)])
  await w.set(3, U1)
  const ok = await w.launch('丙')
  assert.equal(ok.status, 200)
  assert.equal(w.rings.length, 1)
  assert.deepEqual(await w.launch('丁'), CAP(3, 3))
  assert.equal((await rows(w.db, 'select count(*)::int c from relay.launches'))[0].c, 1)
  assert.equal(w.rings.length, 1)
  await w.set(2, U1)
  const r = await w.report([win(1), win(2), { name: '丙', session_id: S(60), engine: 'claude', partner_id: ok.body.partner_id }])
  assert.deepEqual([r.partners.length, r.dropped], [3, undefined])
  assert.deepEqual(await w.launch('丁'), CAP(3, 2))
  await w.set(4, U1)
  assert.equal((await w.launch('丁', PC, 'grok')).status, 200)
  assert.equal((await w.claim()).status, 200)
})

test('#6721 開窗失敗的不佔位子', { skip }, async () => {
  const w = await world()
  await w.set(1, U1)
  const a = await w.launch('丙')
  assert.equal((await w.launch('丁')).status, 409)
  await w.db.query(`update relay.launches set status = 'failed', done_at = now() where id = $1`, [a.body.id])
  assert.equal((await w.launch('丁')).status, 200)
})

test('#6721 怎麼算一位：離線的算、封存的不算、撤掉的設備不算、別的帳號不算、沒有名字的不算', { skip }, async () => {
  const w = await world()
  await w.report([win(1), win(2)])
  await w.report([win(3)], PC2)
  await w.report([win(4), win(5)], OTHER)
  await w.db.exec(`update relay.partners set updated_at = now() - interval '90 days' where partner_id = '${P(1)}'`)
  await w.db.exec(`insert into relay.partners (partner_id, tenant_id, node) values ('${P(8)}', '${T1}', '${PC}')`)
  assert.deepEqual([await w.used(), await w.used(U2)], [3, 2])
  await w.set(3, U1)
  assert.deepEqual(await w.claim(), CAP(3, 3))
  await w.archive(P(1))
  assert.equal(await w.used(), 2)
  assert.equal((await w.claim()).status, 200)
  assert.equal((await w.claim()).status, 409)
  await w.archive(P(1), false)
  assert.equal(await w.used(), 4)
  await w.db.exec(`update relay.nodes set status = 'left' where id = '${PC2}'`)
  assert.equal(await w.used(), 3)
  assert.equal((await w.claim(OTHER)).status, 200)
})

test('#6721 全站預設與帳號覆寫：帳號優先；兩個都能拿掉，拿掉全站就回到不限制；範圍 1 到 100000，其他鍵的規則不變', { skip }, async () => {
  const w = await world()
  await w.report([win(1)])
  await w.report([win(4)], OTHER)
  assert.deepEqual(await w.set(1), { ok: true })
  assert.deepEqual([(await w.claim()).status, (await w.claim(OTHER)).status], [409, 409])
  assert.deepEqual(await w.set(100000, U1), { ok: true })
  assert.deepEqual([(await w.claim()).status, (await w.claim(OTHER)).status], [200, 409])
  assert.deepEqual(await w.set(null, U1), { ok: true })
  assert.equal((await w.claim()).status, 409)
  assert.deepEqual(await w.set(null), { ok: true })
  assert.deepEqual([(await w.claim()).status, (await w.claim(OTHER)).status], [200, 200])
  for (const v of [0, -1, 100001]) assert.deepEqual(await w.set(v, U1), { error: 'bad_request' }, String(v))
  for (const [k, max] of [['node_cap_total', 1000], ['node_cap_cloud', 1000], ['attach_mb_total', 102400], ['attach_mb_ai', 102400], ['attach_keep_days', 3650]]) {
    assert.deepEqual(await w.set(max, U1, k), { ok: true }, k)
    assert.deepEqual(await w.set(max + 1, U1, k), { error: 'bad_request' }, k)
    assert.deepEqual(await w.set(null, null, k), { error: 'bad_request' }, k)
  }
  await assert.rejects(() => w.db.query(`insert into relay.account_limits values ($1, 'partner_cap', 100001)`, [U2]), /account_limits_value_check/)
})

test('#6721 重跑不蓋掉改過的值；前端角色不能呼叫；回復之後不再擋、別的設定還在，可以再套回來', { skip }, async () => {
  const w = await world()
  await w.report([win(1)])
  await w.set(1)
  await w.set(1, U1)
  await w.set(9, U1, 'attach_keep_days')
  await w.db.exec(mig)
  assert.equal((await w.claim()).status, 409)
  const acl = await rows(w.db, `select p.proname n, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') u
    from pg_proc p where p.proname in ('partner_cap', 'partner_count', 'partner_cap_hit', 'asn_relay_partner_sync_core', 'asn_relay_partner_claim', 'asn_relay_launch', 'asn_relay_limit_set')`)
  assert.ok(acl.length >= 7)
  for (const r of acl) assert.deepEqual([r.a, r.u], [false, false], r.n)
  await w.db.exec(down)
  assert.equal((await w.claim()).status, 200)
  assert.equal((await w.launch('丙')).status, 200)
  assert.equal((await w.report([win(1), win(2)])).partners.length, 2)
  assert.deepEqual(await rows(w.db, 'select key, value from relay.account_limits'), [{ key: 'attach_keep_days', value: 9 }])
  assert.deepEqual(await w.set(5, U1), { error: 'bad_request' })
  await w.db.exec(mig)
  assert.equal((await w.claim()).status, 200)
})
