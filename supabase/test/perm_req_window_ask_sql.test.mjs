import { closeAtEnd, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { skip, U1, U2, T1, T2, PC, PH, PH_OLD, OTHER, OTHER_PH, HASH, HASH2, LOGIN_FULL, TRUST_FULL, uuid, boot, rpc, caps, launch, create, list, decide, take, ready, read, files, F } from './_perm_ask_boot.mjs'

closeAtEnd()

const rd = s => s.replace(/\r+\n/g, '\n')
const mig = read(F)
const down = rd(fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const bare = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--\s.*$/, '').trimEnd()).join('\n')
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return bare(sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11))
}

const PREVIOUS = {
  'public.asn_relay_perm_req_create': '20261130740000_term_perm_notice_partner_id.sql',
  'public.asn_relay_perm_req_list': '20261130740000_term_perm_notice_partner_id.sql',
  'public.asn_relay_perm_req_take': '20261130740000_term_perm_notice_partner_id.sql',
  'public.asn_relay_perm_req_decide': '20261125310000_perm_req_decide_bell.sql',
  'public.asn_relay_set_node_caps': '20261212234600_node_caps_no_rewrite.sql',
}
const NEW_CREATE = 'public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text, text, text)'
const OLD_CREATE = 'public.asn_relay_perm_req_create(text, text, text, boolean, jsonb, text, jsonb, jsonb, integer, text)'

test('靜態：排在既有檔的後面、版本號沒撞、回復檔的五支函式逐字等於上一版', () => {
  assert.ok(files.includes(F))
  assert.ok(files.at(-1) >= F)
  assert.equal(files.filter(f => f.startsWith('20261215080000_')).length, 1)
  for (const [name, file] of Object.entries(PREVIOUS)) {
    assert.ok(files.includes(file) && file < F, file)
    assert.deepEqual(files.filter(f => f > file && f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`)), [], `${name} 本張之前最後一次定義`)
    assert.equal(body(down, name), body(read(file), name), name)
  }
})

test('靜態：交易內、函式都是 security definer 加空 search_path、只給 service_role、只加欄位與參數', () => {
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const heads = [...code(mig).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, 5)
  for (const h of heads) assert.match(h, /security definer\s+set search_path (to|=) ''/i, h)
  const outside = code(mig).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
  assert.doesNotMatch(outside, /drop table|drop column|truncate|delete from|insert into|update relay|primary key/i)
  assert.deepEqual(outside.match(/alter table[^;]*;/gi), [
    'alter table relay.perm_requests add column if not exists launch_id uuid;',
    'alter table relay.perm_requests add column if not exists ask_kind text;',
    'alter table relay.perm_requests drop constraint if exists perm_requests_ask_kind_check;',
    "alter table relay.perm_requests add constraint perm_requests_ask_kind_check check (ask_kind is null or ask_kind in ('window', 'login'));",
  ])
  assert.deepEqual(outside.match(/drop function[^;]*;/gi), [`drop function if exists ${OLD_CREATE};`])
  assert.doesNotMatch(code(mig), /grant [^;]*to (anon|authenticated|public)/i)
  assert.doesNotMatch(code(down).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY'), /drop column|drop table|truncate|delete from|alter table/i)
  for (const sig of [NEW_CREATE, 'public.asn_relay_perm_req_list(text, uuid)', 'public.asn_relay_perm_req_take(text)', 'public.asn_relay_set_node_caps(text, jsonb)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
  assert.ok(down.includes(`drop function if exists ${NEW_CREATE.replace('public.', 'public.')};`))
})


test('舊簽章相容：不帶新參數的建立、列出、決定、領取照上一版，新欄位是空的，沒有能力的設備也看得到', { skip }, async () => {
  const db = await boot()
  const c = await create(db)
  assert.ok(c.id, JSON.stringify(c))
  assert.equal(c.gated, false)
  assert.deepEqual(c.bell_topics.sort(), ['bell-phn1a1', 'bell-phn2b2'])
  const r = (await db.query('select launch_id, ask_kind from relay.perm_requests where id = $1', [c.id])).rows[0]
  assert.deepEqual(r, { launch_id: null, ask_kind: null })
  const l = (await list(db, PH_OLD)).requests
  assert.equal(l.length, 1)
  assert.equal(l[0].ask_kind, null)
  assert.equal((await decide(db, c.id, { actor: PH_OLD })).status, 'decided')
  const t = (await take(db)).requests[0]
  assert.deepEqual([t.id, t.choice_n, t.launch_id, t.ask_kind], [c.id, 1, null, null])
})

test('舊簽章相容：六個參數的薄包裝與十個參數的呼叫都還在', { skip }, async () => {
  const db = await boot()
  const six = await rpc(db, 'asn_relay_perm_req_create', { p_node: PC, p_window_name: '小乙', p_prompt_text: '要執行嗎', p_complete: true, p_options: JSON.stringify([{ n: 1, label: 'Yes' }]), p_hash: HASH })
  assert.ok(six.id, JSON.stringify(six))
  const ten = await rpc(db, 'asn_relay_perm_req_create', { p_node: PC, p_window_name: '小丙', p_prompt_text: '要執行嗎', p_complete: true, p_options: JSON.stringify([{ n: 1, label: 'Yes' }]), p_hash: HASH, p_options_full: null, p_risk: null, p_full_len: null, p_partner_id: null })
  assert.ok(ten.id, JSON.stringify(ten))
  const n = (await db.query("select count(*)::int c from pg_proc where proname = 'asn_relay_perm_req_create' and pronamespace = 'public'::regnamespace")).rows[0].c
  assert.equal(n, 2, '六個參數的包裝加十二個參數那支，沒有留下十個參數的舊簽章')
})

test('能力閘門：建的那台沒有 ask_serve 回 unsupported；沒有顯示端回 no_viewer；兩邊都有才建，只敲有 ask_show 的設備', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'unsupported' })
  await caps(db, PC, { ask_serve: 1 })
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'no_viewer' })
  await caps(db, PH_OLD, { login_phone: 1 })
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'no_viewer' }, '只有別的能力不算')
  await caps(db, OTHER_PH, { ask_show: 1 })
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'no_viewer' }, '別人的設備不算')
  await caps(db, PC, { ask_serve: 1, ask_show: 1 })
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'no_viewer' }, '自己這台不算顯示端')
  await caps(db, PH, { ask_show: 1 })
  const c = await create(db, { kind: 'window' })
  assert.ok(c.id, JSON.stringify(c))
  assert.equal(c.gated, true)
  assert.deepEqual(c.bell_topics, ['bell-phn1a1'], '沒有 ask_show 的設備不敲門鈴')
  assert.equal((await db.query('select count(*)::int c from relay.perm_requests')).rows[0].c, 1, '前面失敗的都沒有建')
})

test('能力閘門：過期的能力不算、離線的設備不算', { skip }, async () => {
  const db = await ready()
  await db.query("update relay.nodes set caps_at = now() - interval '1 hour' where id = $1", [PH])
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'no_viewer' })
  await caps(db, PH, { ask_show: 1 })
  await db.query("update relay.asn_presence set updated_at = now() - interval '1 hour' where node = $1", [PC])
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'unsupported' })
})

test('能力閘門：列出與決定——沒有 ask_show 的設備看不到、按不了，只有舊種類照舊', { skip }, async () => {
  const db = await ready()
  const plain = await create(db, { name: '舊種類', hash: HASH2 })
  const win = await create(db, { kind: 'window', launch: await launch(db, PC) })
  assert.ok(plain.id && win.id)
  assert.deepEqual((await list(db, PH_OLD)).requests.map(r => r.id), [plain.id], '舊手機只看到舊種類，沒有空框')
  assert.deepEqual((await list(db, PH)).requests.map(r => r.ask_kind).sort((a, b) => String(a).localeCompare(String(b))), [null, 'window'])
  assert.deepEqual(await decide(db, win.id, { actor: PH_OLD }), { error: 'not_found' })
  assert.equal((await db.query('select status from relay.perm_requests where id = $1', [win.id])).rows[0].status, 'pending')
  const ok = await decide(db, win.id, { actor: PH })
  assert.equal(ok.status, 'decided')
  const t = (await take(db)).requests.find(r => r.id === win.id)
  assert.deepEqual([t.ask_kind, t.choice_n, typeof t.launch_id], ['window', 1, 'string'])
})

test('同帳號限制：別人的設備列不到、決不了；不是自己的簽章一律 forbidden', { skip }, async () => {
  const db = await ready()
  await caps(db, OTHER, { ask_serve: 1 })
  await caps(db, OTHER_PH, { ask_show: 1 })
  const mine = await create(db, { kind: 'window' })
  assert.deepEqual((await list(db, OTHER_PH, U2)).requests, [])
  assert.deepEqual(await decide(db, mine.id, { actor: OTHER_PH, user: U2 }), { error: 'forbidden' })
  assert.deepEqual(await decide(db, mine.id, { actor: PH, user: U2 }), { error: 'forbidden' })
  assert.deepEqual(await list(db, PH, null), { error: 'forbidden' })
  const theirs = await create(db, { node: OTHER, kind: 'window', name: '外人' })
  assert.ok(theirs.id)
  assert.deepEqual((await list(db, PH)).requests.map(r => r.id), [mine.id], '別人的請求不會出現在我這邊')
})

test('開窗編號：只記這台節點自己的開窗紀錄；別台的、亂寫的都丟掉但照常建立；同編號算忙碌', { skip }, async () => {
  const db = await ready()
  await caps(db, OTHER, { ask_serve: 1 })
  const own = await launch(db, PC)
  const foreign = await launch(db, OTHER)
  const stored = async id => (await db.query('select launch_id from relay.perm_requests where id = $1', [id])).rows[0].launch_id
  const a = await create(db, { kind: 'window', launch: own })
  assert.equal(await stored(a.id), own)
  for (const [i, bad] of [foreign, uuid(), 'not-a-uuid', '', own.toUpperCase().replace(/-/g, '')].entries()) {
    const c = await create(db, { kind: 'window', name: `壞${i}`, launch: bad, hash: HASH2 })
    assert.ok(c.id, JSON.stringify([bad, c]))
    assert.equal(await stored(c.id), null, `不記：${bad}`)
    await rpc(db, 'asn_relay_perm_req_result', { p_node: PC, p_id: c.id, p_status: 'cancelled', p_detail: null })
  }
  assert.deepEqual(await create(db, { kind: 'window', name: '換了視窗名', launch: own }), { error: 'busy' })
})

test('原有的限制照舊：同視窗同時一筆、每台每小時 60 筆、不認得的種類回 bad_request', { skip }, async () => {
  const db = await ready()
  assert.ok((await create(db, { kind: 'window' })).id)
  assert.deepEqual(await create(db, { kind: 'window' }), { error: 'busy' })
  assert.deepEqual(await create(db, { kind: 'bogus', name: '乙' }), { error: 'bad_request' })
  assert.deepEqual(await create(db, { kind: '', name: '丙' }), { error: 'bad_request' })
  await db.query(`insert into relay.perm_requests(tenant_id, node, window_name, prompt_text, complete, options, body_hash, status)
    select $1, $2, 'w' || g, null, true, null, $3, 'expired' from generate_series(1, 60) g`, [T1, PC, HASH])
  assert.deepEqual(await create(db, { kind: 'window', name: '第六十一' }), { error: 'rate_limited' })
})

test('登入框：選項只有一顆登入，經閘門才建，手機按下去領得到', { skip }, async () => {
  const db = await ready()
  const c = await create(db, { kind: 'login', name: '小甲', text: '需要登入', options: [{ n: 1, label: '登入' }], full: LOGIN_FULL })
  assert.ok(c.id, JSON.stringify(c))
  const l = (await list(db, PH)).requests[0]
  assert.deepEqual([l.ask_kind, l.options_full], ['login', [{ n: 1, label: '登入', kind: 'other' }]])
  assert.equal((await decide(db, c.id)).status, 'decided')
  assert.equal((await take(db)).requests[0].ask_kind, 'login')
  const old = await boot()
  await caps(old, PC, { ask_serve: 1 })
  assert.deepEqual(await create(old, { kind: 'login', name: '小乙', text: '需要登入', options: [{ n: 1, label: '登入' }], full: LOGIN_FULL }), { error: 'no_viewer' })
})

test('能力名單：收 ask_serve、ask_show 與 login_phone，其餘一律 bad_request', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await caps(db, PC, { login_phone: 1, ask_serve: 1, ask_show: 2 }), { ok: true })
  for (const bad of [{ ask_other: 1 }, { ask_serve: 0 }, { ask_serve: '1' }, { ask_show: 100 }, []]) assert.deepEqual(await caps(db, PC, bad), { error: 'bad_request' }, JSON.stringify(bad))
})

test('回復：十個參數的舊簽章回來、新簽章不在、閘門住的請求被取消、舊種類照舊', { skip }, async () => {
  const db = await ready()
  const win = await create(db, { kind: 'window' })
  const plain = await create(db, { name: '舊種類', hash: HASH2 })
  await db.exec(down)
  const sigs = (await db.query("select oidvectortypes(proargtypes) a from pg_proc where proname = 'asn_relay_perm_req_create' and pronamespace = 'public'::regnamespace order by 1")).rows.map(r => r.a)
  assert.ok(!sigs.some(s => s.split(', ').length === 12))
  assert.ok(sigs.some(s => s.split(', ').length === 10))
  assert.deepEqual((await list(db, PH_OLD)).requests.map(r => r.id), [plain.id], '回復後閘門住的請求不會露給舊函式')
  assert.equal((await db.query('select status from relay.perm_requests where id = $1', [win.id])).rows[0].status, 'cancelled')
  assert.deepEqual(await caps(db, PC, { ask_serve: 1 }), { error: 'bad_request' })
  assert.deepEqual(await caps(db, PC, { login_phone: 1 }), { ok: true })
  assert.ok((await rpc(db, 'asn_relay_perm_req_create', { p_node: PC, p_window_name: '回復後', p_prompt_text: 'x', p_complete: true, p_options: '[]', p_hash: HASH, p_options_full: null, p_risk: null, p_full_len: null })).id)
  await db.exec(mig)
  await caps(db, PC, { ask_serve: 1 })
  assert.ok((await create(db, { kind: 'window', name: '再套一次' })).id, '回復後可以再套一次')
})

const MUTANTS = {
  '拿掉建的那台要有 ask_serve': s => s.replace("    if not relay.node_cap_fresh(p_node, 'ask_serve') then\n      return jsonb_build_object('error', 'unsupported');\n    end if;\n", ''),
  '拿掉要有顯示端': s => s.replace("      return jsonb_build_object('error', 'no_viewer');", '      null;'),
  '列出不看 ask_show': s => s.replace('      and (r.ask_kind is null or v_show);', ';'),
  '決定不看 ask_show': s => s.replace("  if r.ask_kind is not null and not relay.node_cap_fresh(p_actor, 'ask_show') then\n    return jsonb_build_object('error', 'not_found');\n  end if;\n", ''),
  '開窗編號不驗是自己的': s => s.replace('and l.node = p_node;', ';'),
  '忙碌不看開窗編號': s => s.replace(' or (v_launch is not null and launch_id = v_launch)', ''),
  '門鈴不限有 ask_show': s => s.replace("\n      and (p_ask_kind is null or relay.node_cap_fresh(n.id, 'ask_show'))", ''),
  '能力白名單少收': s => s.replace("('login_phone', 'ask_serve', 'ask_show')", "('login_phone')"),
  '不認得的種類照收': s => s.replace("  if p_ask_kind is not null and p_ask_kind not in ('window', 'login') then\n    return jsonb_build_object('error', 'bad_request');\n  end if;\n", ''),
  '領取不回編號與種類': s => s.replace(",\n      'launch_id', t.launch_id, 'ask_kind', t.ask_kind)", ')'),
}
const probe = async mutate => useThenClose(await ready({ mutate }), async db => {
  const out = {}
  const own = await launch(db, PC)
  const first = await create(db, { kind: 'window', name: '甲', launch: own })
  out.created = [first.gated, first.bell_topics]
  out.sameLaunchBusy = await create(db, { kind: 'window', name: '換名', launch: own })
  out.oldList = (await list(db, PH_OLD)).requests.map(r => r.ask_kind)
  out.oldDecide = await decide(db, first.id, { actor: PH_OLD })
  out.badKind = await create(db, { kind: 'bogus', name: '丙' })
  out.capsOther = await caps(db, OTHER, { ask_show: 1 })
  await caps(db, OTHER, { ask_serve: 1 })
  const foreign = await launch(db, OTHER)
  const f = await create(db, { kind: 'window', name: '丁', launch: foreign })
  out.foreignLaunch = (await db.query('select launch_id from relay.perm_requests where id = $1', [f.id])).rows[0]?.launch_id ?? null
  await decide(db, first.id)
  out.taken = (await take(db)).requests.map(r => [r.ask_kind, typeof r.launch_id])
  out.noViewer = await useThenClose(await boot({ mutate }), async solo => {
    await caps(solo, PC, { ask_serve: 1 })
    return await create(solo, { kind: 'window' })
  })
  out.noServe = await useThenClose(await boot({ mutate }), bare => create(bare, { kind: 'window' }))
  return out
})

test('還原驗證：每個變種的後台，探測結果都和正版不同', { skip }, async () => {
  const good = await probe({})
  assert.deepEqual(good.created, [true, ['bell-phn1a1']])
  assert.deepEqual(good.sameLaunchBusy, { error: 'busy' })
  assert.deepEqual(good.oldList, [])
  assert.deepEqual(good.oldDecide, { error: 'not_found' })
  assert.deepEqual(good.badKind, { error: 'bad_request' })
  assert.deepEqual(good.capsOther, { ok: true })
  assert.equal(good.foreignLaunch, null)
  assert.deepEqual(good.taken, [['window', 'string']])
  assert.deepEqual(good.noViewer, { error: 'no_viewer' })
  assert.deepEqual(good.noServe, { error: 'unsupported' })
  for (const [label, fn] of Object.entries(MUTANTS)) {
    assert.notEqual(fn(mig), mig, `變種要真的改到：${label}`)
    const bad = await probe({ [F]: fn }).catch(e => ({ crashed: String(e.message) }))
    assert.notDeepEqual(bad, good, `變種沒被抓到：${label}`)
  }
})
