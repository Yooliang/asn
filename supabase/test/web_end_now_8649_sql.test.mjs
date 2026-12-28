import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261228649000_web_end_now.sql'
const files = migrationFiles()
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).map(l => l.replace(/\s+--\s.*$/, '')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').trim()
const body = (sql, qname) => {
  const low = sql.toLowerCase()
  const s = low.indexOf(`create or replace function ${qname}(`)
  assert.ok(s >= 0, qname)
  return sql.slice(s, low.indexOf('$function$;', low.indexOf('$function$', s) + 10) + 11)
}
const lastBefore = fn => files.filter(f => f < F && readMigration(f).toLowerCase().includes(`create or replace function ${fn}(`)).at(-1)

const KNOCK = 'relay.web_view_knock'
const WEB_LOCK = "perform pg_advisory_xact_lock(hashtext('web_touch:' || p_signed_user::text));"
const START_CHECK = "if not exists (select 1 from relay.web_sessions s join relay.nodes n on n.id = s.node_id join relay.tenants t on t.id = n.tenant_id where s.node_id = p_actor and s.user_id = p_signed_user and s.signed_out_at is null and n.status = 'active' and t.status = 'active' and (s.opened_at is not null or not relay.web_pin_held(p_signed_user))) then return jsonb_build_object('error', 'forbidden'); end if;"
const OWNS = "if p_signed_user is null or not public.asn_user_owns_node(p_signed_user, p_actor) then return jsonb_build_object('error', 'forbidden'); end if;"

const PREV = {
  'relay.web_ended': '20261224380000_web_ended_nodes.sql',
  'relay.web_end_sessions': '20261228538000_web_view_key.sql',
  'public.asn_relay_web_logout_all': '20261228538000_web_view_key.sql',
  'public.asn_relay_web_pin': '20261227690000_web_pin_set_again.sql',
  'public.asn_relay_device_web_pin_set': '20261225310000_web_pin.sql',
  'public.asn_relay_term_view_start': '20261228538000_web_view_key.sql',
}
const ADDED = {
  'relay.web_ended': [
    ['returns jsonb language sql immutable set', 'returns jsonb language sql stable set'],
    ["jsonb_build_object('tenant', p_tenant, 'nodes', p_nodes))", `jsonb_build_object('tenant', p_tenant, 'nodes', p_nodes) || ${KNOCK}(p_nodes))`],
  ],
  'relay.web_end_sessions': [["'nodes', to_jsonb(v_nodes)); end;", `'nodes', to_jsonb(v_nodes)) || ${KNOCK}(to_jsonb(v_nodes)); end;`]],
  'public.asn_relay_web_logout_all': [["'nodes', v_linked);", `'nodes', v_linked) || ${KNOCK}(to_jsonb(v_nodes));`]],
  'public.asn_relay_web_pin': [
    ["if p_op = 'lock' then return jsonb_build_object('ok', true, 'nodes', relay.web_lock_sessions(p_user, v_s.id, true)) || relay.web_pin_state(p_user, null);",
      `if p_op = 'lock' then v_nodes := relay.web_lock_sessions(p_user, v_s.id, true); return jsonb_build_object('ok', true, 'nodes', v_nodes) || ${KNOCK}(v_nodes) || relay.web_pin_state(p_user, null);`],
    ["return jsonb_build_object('ok', true, 'nodes', v_nodes) || case when v_reset", `return jsonb_build_object('ok', true, 'nodes', v_nodes) || ${KNOCK}(v_nodes) || case when v_reset`],
  ],
  'public.asn_relay_device_web_pin_set': [["return jsonb_build_object('ok', true, 'nodes', v_nodes);", `return jsonb_build_object('ok', true, 'nodes', v_nodes) || ${KNOCK}(v_nodes);`]],
  'public.asn_relay_term_view_start': [[OWNS, `${OWNS} if exists (select 1 from relay.nodes where id = p_actor and kind = 'web') then ${WEB_LOCK} ${START_CHECK} end if;`]],
}

test('#8649 靜態：版本號沒撞；改寫的六支函式從最新一版複製，只多了該多的那幾句；回復檔逐字換回上一版', () => {
  assert.equal(files.filter(f => f.startsWith(F.slice(0, 14))).length, 1, '版本號沒撞')
  for (const [fn, prev] of Object.entries(PREV)) {
    assert.equal(lastBefore(fn), prev, `${fn} 本張之前最後一次定義`)
    let want = squash(body(readMigration(prev), fn))
    for (const [a, b] of ADDED[fn]) {
      assert.equal(want.split(a).length, 2, `${fn} 上一版找得到：${a}`)
      want = want.replace(a, b)
    }
    assert.equal(squash(body(mig, fn)), want, `${fn} 只多了該多的`)
    assert.equal(squash(body(down, fn)), squash(body(readMigration(prev), fn)), `${fn} 回復檔逐字＝上一版`)
  }
})

test('#8649 靜態：交易內；新函式不給前端；不刪資料、可自動套用；回復檔先拿掉觸發器，最後拿掉新函式', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
  }
  assert.deepEqual(destructiveParts(mig), [])
  for (const sig of [`${KNOCK}(jsonb)`, 'relay.tenant_off_end_views()']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), `回復檔拿掉 ${sig}`)
  }
  assert.deepEqual([...code(mig).matchAll(/grant execute on function ([^ ]+\([^)]*\)) to service_role;/g)].map(m => m[1]).sort(),
    ['public.asn_relay_device_web_pin_set(uuid, text, text)', 'public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text, text)', 'public.asn_relay_web_logout_all(uuid)', 'public.asn_relay_web_pin(uuid, uuid, text, text, text, uuid)'])
  assert.ok(down.indexOf('drop trigger if exists tenants_off_end_views on relay.tenants;') < down.indexOf('create or replace function'))
  assert.ok(down.indexOf(`drop function if exists ${KNOCK}(jsonb);`) > down.lastIndexOf('$function$;'), '用到它的函式都換回去之後才拿掉')
})

test('#8649 靜態：帳號停用只接一個觸發器，叫同一個 relay.web_end_views，不另寫結束觀看與刪金鑰', () => {
  const c = squash(mig)
  assert.match(c, /create trigger tenants_off_end_views after update of status on relay\.tenants for each row when \(old\.status = 'active' and new\.status <> 'active'\) execute function relay\.tenant_off_end_views\(\);/)
  assert.equal(squash(body(mig, 'relay.tenant_off_end_views')).match(/relay\.web_end_views\(/g).length, 1)
  assert.doesNotMatch(c, /delete from relay\.device_keys/)
  assert.doesNotMatch(c, /end_reason = 'web_ended', ended_at/)
  assert.doesNotMatch(c, /create or replace function relay\.web_end_views\(/)
})

test('#8649 靜態：網頁發起觀看先拿帳號鎖，鎖裡查登入；跟交公鑰同一把，鎖在被看那台的鎖之前', () => {
  const fn = squash(body(mig, 'public.asn_relay_term_view_start'))
  const lock = fn.indexOf(WEB_LOCK)
  assert.ok(lock > 0)
  assert.ok(lock < fn.indexOf('from relay.web_sessions s'), '先拿鎖再查登入')
  assert.ok(lock < fn.indexOf("pg_advisory_xact_lock(hashtext('term_view_start:' || p_to_node))"))
  const pub = squash(body(readMigration('20261228538000_web_view_key.sql'), 'public.asn_relay_web_key_publish'))
  assert.ok(pub.includes(WEB_LOCK.replace('p_signed_user', 'p_user')), '交公鑰用的是同一把')
  assert.ok(squash(body(mig, 'relay.tenant_off_end_views')).includes("perform pg_advisory_xact_lock(hashtext('web_touch:' || new.owner_user::text));"), '停用也拿同一把')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const H = n => String(n).repeat(64)
const S = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const V = n => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`
const KEY = c => c.repeat(43)
const PIN = 'a1'.repeat(32)
const NEW_PIN = 'b2'.repeat(32)
const DPUB = 'd'.repeat(43), DSIG = 'e'.repeat(342), TPUB = 't'.repeat(43), TSIG = 's'.repeat(86)
const NOW = f => f <= F
const OLD = f => f < F

async function boot(include = NOW) {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...files.filter(include).map(f => runnable(readMigration(f)))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc9', '家用機', 'k9', 'bell-pc9', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc2', '別人的電腦', 'k2', 'bell-pc2', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');
    insert into relay.device_keys(node, tenant_id, sign_pub, platform, signed_by) values
      ('pc1', '${T1}', '${KEY('P')}', 'desktop', '${U1}'), ('pc9', '${T1}', '${KEY('Q')}', 'desktop', '${U1}'), ('pc2', '${T2}', '${KEY('Z')}', 'desktop', '${U2}');
    insert into relay.asn_presence(node, window_name, version, status) values ('pc1', '小乙', '0.4.24', 'online'), ('pc9', '小乙', '0.4.24', 'online'), ('pc2', '小乙', '0.4.24', 'online');`)
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const rows = async (sql, args) => (await db.query(sql, args)).rows
  const touch = (s, h = H(1), u = U1, pin = false) => one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true, $4)`, [u, s, h, pin])
  const nodeOf = async s => (await rows(`select node_id from relay.web_sessions where session_id = $1`, [s]))[0].node_id
  const login = async (s, h = H(1), u = U1, pin = false) => { const r = await touch(s, h, u, pin); assert.ok(r.node?.id, JSON.stringify(r)); return r.node.id }
  const publish = (s, pub, u = U1) => one(`public.asn_relay_web_key_publish($1::uuid, $2::uuid, $3)`, [u, s, pub])
  const start = (actor, id, scope = 'view', to = 'pc1', u = U1) => one(`public.asn_relay_term_view_start(p_actor => $1, p_signed_user => $2::uuid, p_id => $3::uuid, p_to_node => $4, p_window_name => '小乙', p_d_eph_pub => $5, p_d_sig => $6, p_expires_at => $7::timestamptz, p_scope => $8)`,
    [actor, u, id, to, DPUB, DSIG, new Date(Date.now() + 9 * 60_000).toISOString(), scope])
  const views = async node => rows(`select id, status, end_reason, topic, d_eph_pub, d_sig, t_eph_pub, t_sig, ended_at is not null as ended from relay.term_views where from_node = $1 order by id`, [node])
  const keyOf = async node => (await rows(`select sign_pub, platform from relay.device_keys where node = $1`, [node]))[0] ?? null
  const set = (sql, args) => db.query(sql, args)
  return { db, one, rows, touch, nodeOf, login, publish, start, views, keyOf, set }
}

async function watching(b, s, h, pub, n, { input = true, to = 'pc1', u = U1, pin = false } = {}) {
  const node = await b.login(s, h, u, pin)
  if (pin) assert.equal((await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, $3, $4)`, [u, s, n === 10 ? 'set' : 'open', PIN])).ok, true)
  assert.deepEqual(await b.publish(s, pub, u), { ok: true })
  assert.ok((await b.start(node, V(n), 'view', to, u)).topic)
  if (!input) return node
  assert.ok((await b.start(node, V(n + 1), 'input', to, u)).topic)
  await b.set(`update relay.term_views set status = 'watching', t_eph_pub = $2, t_sig = $3 where id = $1`, [V(n + 1), TPUB, TSIG])
  return node
}

async function scene(include = NOW) {
  const b = await boot(include)
  const mine = await watching(b, S(1), H(1), KEY('A'), 10)
  const other = await watching(b, S(2), H(2), KEY('B'), 20, { input: false, to: 'pc9' })
  const stranger = await watching(b, S(3), H(3), KEY('C'), 40, { input: false, to: 'pc2', u: U2 })
  assert.ok((await b.start('pc9', V(30))).topic, '電腦看電腦的那一筆')
  return { b, mine, other, stranger }
}

const endedByWeb = list => list.length >= 1 && list.every(v => v.status === 'ended' && v.end_reason === 'web_ended' && v.ended
  && v.topic === null && v.d_eph_pub === null && v.d_sig === null && v.t_eph_pub === null && v.t_sig === null)
const stillOn = list => list.length >= 1 && list.every(v => v.status !== 'ended' && v.topic !== null)
const verdict = async (b, node) => ({ views: endedByWeb(await b.views(node)), key: (await b.keyOf(node)) === null })

for (const status of ['suspended', 'deleting']) {
  test(`#8649 驗收一（帳號停用：${status}）：這個帳號每個網頁進行中的觀看都結束、原因 web_ended、網頁金鑰刪掉；電腦看電腦、別的帳號照常；對照舊程式不會結束`, { skip }, async () => {
    const { b, mine, other, stranger } = await scene()
    await b.set(`update relay.tenants set status = $2 where id = $1`, [T1, status])
    assert.deepEqual(await verdict(b, mine), { views: true, key: true })
    assert.deepEqual(await verdict(b, other), { views: true, key: true })
    assert.ok(stillOn(await b.views('pc9')), '電腦看電腦照常')
    assert.equal((await b.keyOf('pc1')).sign_pub, KEY('P'), '電腦的金鑰不動')
    assert.ok(stillOn(await b.views(stranger)), '別的帳號照常')
    assert.equal((await b.keyOf(stranger)).sign_pub, KEY('C'))
    assert.equal((await b.rows(`select count(*)::int n from relay.web_sessions where signed_out_at is not null`))[0].n, 0, '只結束觀看，不替帳號登出')
    const o = await scene(OLD)
    await o.b.set(`update relay.tenants set status = $2 where id = $1`, [T1, status])
    assert.equal(stillOn(await o.b.views(o.mine)), true, '舊程式：觀看還在')
  })
}

test('#8649 驗收一：帳號狀態沒變成停用（改別的欄位、本來就停用再改一次、恢復）不動任何觀看', { skip }, async () => {
  const { b, mine } = await scene()
  await b.set(`update relay.tenants set owner_name = '阿明二', features = features || '{"x":1}'::jsonb where id = $1`, [T1])
  await b.set(`update relay.tenants set status = 'active' where id = $1`, [T1])
  assert.ok(stillOn(await b.views(mine)))
  await b.set(`update relay.tenants set status = 'suspended' where id = $1`, [T1])
  await b.set(`update relay.term_views set status = 'watching', end_reason = null, ended_at = null, topic = 'tv_x' where id = $1`, [V(10)])
  await b.set(`update relay.tenants set status = 'deleting' where id = $1`, [T1])
  await b.set(`update relay.tenants set status = 'active' where id = $1`, [T1])
  assert.equal((await b.rows(`select status from relay.term_views where id = $1`, [V(10)]))[0].status, 'watching', '停用中再改、恢復都不重跑')
})

test('#8649 驗收二：網頁登入被鎖住、帳號停用、已登出時發起觀看會失敗（forbidden），不寫任何一列；對照舊程式鎖住與停用會建出來', { skip }, async () => {
  const run = async include => {
    const b = await boot(include)
    const out = {}
    const node = await watching(b, S(1), H(1), KEY('A'), 10, { input: false, pin: true })
    await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'lock')`, [U1, S(1)])
    await b.set(`insert into relay.device_keys(node, tenant_id, sign_pub, platform, signed_by) values ($1, $2, $3, 'web', $4) on conflict (node) do nothing`, [node, T1, KEY('A'), U1])
    out.鎖住 = (await b.start(node, V(50))).error ?? 'ok'
    assert.ok((await b.start('pc9', V(51))).topic, '電腦看電腦不受網頁鎖住影響')
    const other = await watching(b, S(2), H(2), KEY('B'), 20, { input: false, pin: true })
    await b.set(`update relay.tenants set status = 'suspended' where id = $1`, [T1])
    await b.set(`insert into relay.device_keys(node, tenant_id, sign_pub, platform, signed_by) values ($1, $2, $3, 'web', $4) on conflict (node) do nothing`, [other, T1, KEY('B'), U1])
    out.停用 = (await b.start(other, V(60))).error ?? 'ok'
    await b.set(`update relay.tenants set status = 'active' where id = $1`, [T1])
    await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, other])
    out.登出 = (await b.start(other, V(70))).error ?? 'ok'
    out.寫入 = (await b.rows(`select id from relay.term_views where id = any($1::uuid[])`, [[V(50), V(60), V(70)]])).map(r => r.id)
    return out
  }
  assert.deepEqual(await run(NOW), { 鎖住: 'forbidden', 停用: 'forbidden', 登出: 'forbidden', 寫入: [] })
  const old = await run(OLD)
  assert.deepEqual([old.鎖住, old.停用], ['ok', 'ok'], '舊程式：鎖住、停用的網頁還建得出來')
})

test('#8649 驗收二：沒鎖住的網頁、輸入 PIN 打開之後、不用 PIN 的帳號都照常發起', { skip }, async () => {
  const b = await boot()
  const node = await watching(b, S(1), H(1), KEY('A'), 10, { input: false, pin: true })
  await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'lock')`, [U1, S(1)])
  assert.equal((await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'open', $3)`, [U1, S(1), PIN])).ok, true)
  await b.publish(S(1), KEY('A'))
  assert.ok((await b.start(node, V(50))).topic)
  const free = await b.login(S(5), H(5), U2)
  await b.publish(S(5), KEY('E'), U2)
  assert.ok((await b.start(free, V(60), 'view', 'pc2', U2)).topic)
})

const knockOf = r => r?.view_topics ?? r?.ended?.view_topics ?? null

const ENDINGS = {
  網頁按登出: (b, s) => b.nodeOf(s).then(n => b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, n])),
  設備頁登出一筆: (b, s) => b.nodeOf(s).then(n => b.one(`public.asn_relay_device_web_logout($1::uuid, 'pc9', $2, false)`, [U1, n])),
  閒置: async (b, s, h) => { await b.set(`update relay.web_sessions set last_seen_at = now() - interval '5 hours' where session_id = $1`, [s]); return b.touch(s, h) },
  滿十四天: async (b, s, h) => { await b.set(`update relay.web_sessions set first_seen_at = now() - interval '15 days' where session_id = $1`, [s]); return b.touch(s, h) },
  被新登入取代: (b, s, h) => b.touch(S(9), h),
  網頁登出全部: b => b.one(`public.asn_relay_web_logout_all($1::uuid)`, [U1]),
  設備頁登出全部: b => b.one(`public.asn_relay_device_web_logout($1::uuid, 'pc9', null, true)`, [U1]),
}

for (const [label, end] of Object.entries(ENDINGS)) {
  test(`#8649 驗收三（${label}）：回傳裡帶被看的電腦的門鈴代號，只帶這次結束的；電腦看電腦、別的帳號不帶；再問一次不重帶`, { skip }, async () => {
    const { b } = await scene()
    const all = label.includes('全部')
    const r = await end(b, S(1), H(1))
    assert.deepEqual(knockOf(r), all ? ['bell-pc1', 'bell-pc9'] : ['bell-pc1'], JSON.stringify(r))
    if (['閒置', '滿十四天'].includes(label)) assert.equal(knockOf(await b.touch(S(1), H(1))), null, '已登出的再打一次不再敲')
  })
}

const LOCKS = {
  網頁按鎖住: { end: b => b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'lock')`, [U1, S(1)]), want: ['bell-pc1'] },
  有PIN閒置鎖住: { end: async b => { await b.set(`update relay.web_sessions set last_seen_at = now() - interval '5 hours' where session_id = $1`, [S(1)]); return b.touch(S(1), H(1), U1, true) }, want: ['bell-pc1'] },
  改PIN鎖住其他網頁: { end: b => b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'set', $3, $4)`, [U1, S(2), NEW_PIN, PIN]), want: ['bell-pc1'] },
  設備頁設PIN鎖住全部: { end: b => b.one(`public.asn_relay_device_web_pin_set($1::uuid, 'pc9', $2)`, [U1, NEW_PIN]), want: ['bell-pc1', 'bell-pc9'] },
}

for (const [label, { end, want }] of Object.entries(LOCKS)) {
  test(`#8649 驗收三（${label}）：回傳裡帶被看的電腦的門鈴代號`, { skip }, async () => {
    const b = await boot()
    await watching(b, S(1), H(1), KEY('A'), 10, { pin: true })
    await watching(b, S(2), H(2), KEY('B'), 20, { input: false, to: 'pc9', pin: true })
    assert.ok((await b.start('pc9', V(30))).topic)
    const r = await end(b)
    assert.deepEqual(knockOf(r), want, JSON.stringify(r))
  })
}

test('#8649 驗收三：沒有進行中觀看的網頁登出、鎖住，回傳的形狀跟原本一樣（不帶門鈴代號）', { skip }, async () => {
  const b = await boot()
  const node = await b.login(S(1))
  const r = await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, node])
  assert.deepEqual(Object.keys(r).sort(), ['bell_topics', 'count', 'nodes'])
  await b.login(S(2), H(2), U1, true)
  await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'set', $3)`, [U1, S(2), PIN])
  assert.equal(knockOf(await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'lock')`, [U1, S(2)])), null)
  await b.set(`update relay.web_sessions set first_seen_at = now() - interval '15 days' where session_id = $1`, [S(2)])
  const t = await b.touch(S(2), H(2), U1, true)
  assert.equal(t.error, 'signed_out')
  assert.deepEqual(Object.keys(t.ended).sort(), ['nodes', 'tenant'])
})

test('#8649 驗收三：被看的電腦已經撤銷就不帶它的門鈴代號', { skip }, async () => {
  const { b, mine } = await scene()
  await b.set(`update relay.nodes set status = 'revoked' where id = 'pc1'`)
  const r = await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, mine])
  assert.equal(knockOf(r), null)
  assert.deepEqual(await verdict(b, mine), { views: true, key: true })
})

test('#8649 驗收四：電腦與手機看畫面不受這張影響（不拿網頁的鎖、帳號停用也照舊建得出來）', { skip }, async () => {
  for (const include of [NOW, OLD]) {
    const b = await boot(include)
    await b.set(`update relay.tenants set status = 'suspended' where id = $1`, [T1])
    assert.ok((await b.start('pc9', V(1))).topic)
    await b.db.close()
  }
})

test('#8649 回復檔：套上之後，改寫的函式、觸發器都跟這張之前一樣，新函式拿掉', { skip }, async () => {
  const defs = async db => (await db.query(`select p.oid::regprocedure::text sig, pg_get_functiondef(p.oid) def from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname in ('relay', 'public') and (p.proname like 'asn_relay_web%' or p.proname like 'web_%' or p.proname in ('asn_relay_term_view_start', 'asn_relay_device_web_pin_set', 'tenant_off_end_views')) order by 1`)).rows
  const trig = async db => (await db.query(`select tgname from pg_trigger where tgrelid = 'relay.tenants'::regclass and not tgisinternal order by 1`)).rows.map(r => r.tgname)
  const before = await boot(OLD)
  const after = await boot(NOW)
  assert.ok((await trig(after.db)).includes('tenants_off_end_views'))
  await after.db.exec(runnable(down))
  assert.deepEqual(await defs(after.db), await defs(before.db))
  assert.deepEqual(await trig(after.db), await trig(before.db))
})
