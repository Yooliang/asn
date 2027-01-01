import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'
import { destructiveParts } from '../../release/migration_risk.mjs'

closeAtEnd()
const F = '20261228538000_web_view_key.sql'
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

const PREV = {
  'relay.web_end_sessions': '20261224380000_web_ended_nodes.sql',
  'public.asn_relay_web_logout_all': '20261224381000_web_logout_all_nodes.sql',
  'relay.web_lock_sessions': '20261225310000_web_pin.sql',
  'public.asn_relay_term_view_start': '20261130740000_term_perm_notice_partner_id.sql',
  'public.asn_relay_term_view_pending': '20261130740000_term_perm_notice_partner_id.sql',
}
const ADDED = {
  'relay.web_end_sessions': [["update relay.nodes set status = 'revoked' where id = any(v_nodes) and kind = 'web';", "update relay.nodes set status = 'revoked' where id = any(v_nodes) and kind = 'web'; perform relay.web_end_views(v_nodes);"]],
  'public.asn_relay_web_logout_all': [["update relay.nodes set status = 'revoked' where id = any(v_nodes) and kind = 'web';", "update relay.nodes set status = 'revoked' where id = any(v_nodes) and kind = 'web'; perform relay.web_end_views(v_nodes);"]],
  'relay.web_lock_sessions': [
    ['declare v_nodes jsonb;', 'declare v_nodes jsonb; v_ids text[];'],
    ["select coalesce(jsonb_agg(node_id order by node_id), '[]'::jsonb) into v_nodes from locked;", "select coalesce(jsonb_agg(node_id order by node_id), '[]'::jsonb), coalesce(array_agg(node_id), array[]::text[]) into v_nodes, v_ids from locked; perform relay.web_end_views(v_ids);"],
  ],
  'public.asn_relay_term_view_start': [["if not public.asn_user_owns_node(p_signed_user, p_to_node) then return jsonb_build_object('error', 'forbidden'); end if;", "if not public.asn_user_owns_node(p_signed_user, p_to_node) then return jsonb_build_object('error', 'forbidden'); end if; if exists (select 1 from relay.nodes where id = p_actor and kind = 'web') and not relay.web_view_version_ok(p_to_node) then return jsonb_build_object('error', 'unsupported'); end if;"]],
  'public.asn_relay_term_view_pending': [
    ["'from_platform', case when k.platform = 'android'", "'from_platform', case when n.kind = 'web' then 'web' when k.platform = 'android'"],
    ["where v.to_node = p_node and v.status = 'requested';", "where v.to_node = p_node and v.status = 'requested' and (n.kind is distinct from 'web' or relay.web_view_version_ok(p_node));"],
  ],
}

test('#8538 靜態：版本號沒撞；改寫的五支函式從最新一版複製，只多了該多的那幾句；回復檔逐字換回上一版', () => {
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

test('#8538 靜態：交易內；新函式不給前端；後台只拿得到交公鑰那一支；不刪資料、可自動套用；回復檔拿掉新函式、先改標籤再換回檢查式', () => {
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /grant [^;]*to (anon|authenticated|public)/i)
  }
  assert.deepEqual(destructiveParts(mig), [], '沒有刪資料的句子，後台可照現有規則自動套用')
  for (const sig of ['public.asn_relay_web_key_publish(uuid, uuid, text)', 'relay.web_end_views(text[])', 'relay.web_view_version_ok(text)']) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(down.includes(`drop function if exists ${sig};`), `回復檔拿掉 ${sig}`)
  }
  assert.deepEqual([...code(mig).matchAll(/grant execute on function ([^ ]+\([^)]*\)) to service_role;/g)].map(m => m[1]).sort(),
    ['public.asn_relay_term_view_pending(text)', 'public.asn_relay_term_view_start(text, uuid, uuid, text, text, text, text, timestamptz, text, text)', 'public.asn_relay_web_key_publish(uuid, uuid, text)', 'public.asn_relay_web_logout_all(uuid)'])
  assert.ok(down.indexOf("update relay.term_views set end_reason = 'viewer_gone' where end_reason = 'web_ended';") < down.indexOf('add constraint term_views_reason_check'), '先改標籤再換回檢查式')
  assert.match(down, /'input_off','clock_off'\]\)\);/)
  assert.match(down, /delete from relay\.device_keys where platform = 'web';/)
})

test('#8538 靜態：結束原因 web_ended 只由後台寫：檢查式多收它，被看的電腦回報結束的名單（資料庫與 Edge）都不收', async () => {
  assert.match(mig, /'input_off','clock_off','web_ended'\]\)\);/)
  const stop = body(readMigration(lastBefore('public.asn_relay_term_view_stop')), 'public.asn_relay_term_view_stop')
  assert.doesNotMatch(stop, /web_ended/)
  const ts = fs.readFileSync(new URL('../functions/_shared/term_view_ctl.ts', import.meta.url), 'utf8')
  assert.equal(ts.match(/export const WEB_ENDED = "([a-z_]+)";/)[1], 'web_ended')
  assert.doesNotMatch(ts.match(/const STOP_REASONS = \[[^\]]*\]/)[0], /web_ended/)
})

test('#8538 靜態：舊版門檻是第一個會認網頁來源的電腦版本 0.4.24，只寫在一處', () => {
  assert.equal(code(mig).match(/array\[0, 4, 24\]/g).length, 1)
  for (const fn of ['public.asn_relay_term_view_start', 'public.asn_relay_term_view_pending']) assert.equal(body(mig, fn).match(/relay\.web_view_version_ok\(/g).length, 1, fn)
})

test('#8538 靜態：交公鑰先拿帳號鎖再查登入，跟網頁登入其他動作同一把鎖', () => {
  const fn = 'public.asn_relay_web_key_publish'
  const latest = files.filter(f => readMigration(f).toLowerCase().includes(`create or replace function ${fn}(`)).at(-1)
  const lock = "perform pg_advisory_xact_lock(hashtext('web_touch:' || p_user::text));"
  const fnBody = squash(body(readMigration(latest), fn))
  const at = fnBody.indexOf(lock)
  assert.ok(at > 0, '有拿帳號鎖')
  assert.ok(at < fnBody.indexOf('from relay.web_sessions'), '拿鎖在查登入之前')
  const touch = 'public.asn_relay_web_touch'
  assert.ok(squash(body(readMigration(files.filter(f => readMigration(f).toLowerCase().includes(`create or replace function ${touch}(`)).at(-1)), touch)).includes(lock), '網頁登入用的是同一把')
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

async function boot(include = NOW, version = '0.4.24') {
  const db = track(await PGlite.after([SUPABASE_STUBS, ...files.filter(include).map(f => runnable(readMigration(f)))]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '阿明'), ('${T2}', '${U2}', '阿華');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('pc9', '家用機', 'k9', 'bell-pc9', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('ph1', '手機', 'k8', 'bell-ph1', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('pc2', '別人的電腦', 'k2', 'bell-pc2', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows');
    insert into relay.device_keys(node, tenant_id, sign_pub, platform, signed_by) values
      ('pc1', '${T1}', '${KEY('P')}', 'desktop', '${U1}'), ('pc9', '${T1}', '${KEY('Q')}', 'desktop', '${U1}'),
      ('ph1', '${T1}', '${KEY('R')}', 'android', '${U1}'), ('pc2', '${T2}', '${KEY('Z')}', 'desktop', '${U2}');`)
  if (version) await db.query(`insert into relay.asn_presence(node, window_name, version, status) values ('pc1', '小乙', $1, 'online')`, [version])
  const one = async (sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
  const rows = async (sql, args) => (await db.query(sql, args)).rows
  const touch = (s, h = H(1), u = U1, pin = false) => one(`public.asn_relay_web_touch($1::uuid, $2::uuid, $3, '瀏覽器', true, $4)`, [u, s, h, pin])
  const nodeOf = async s => (await rows(`select node_id from relay.web_sessions where session_id = $1`, [s]))[0].node_id
  const login = async (s, h = H(1), u = U1, pin = false) => { const r = await touch(s, h, u, pin); assert.ok(r.node?.id, JSON.stringify(r)); return r.node.id }
  const publish = include === OLD
    ? async (s, pub) => { await db.query(`insert into relay.device_keys(node, tenant_id, sign_pub, platform, signed_by) select n.id, n.tenant_id, $2, 'web', w.user_id from relay.web_sessions w join relay.nodes n on n.id = w.node_id where w.session_id = $1`, [s, pub]); return { ok: true } }
    : (s, pub, u = U1) => one(`public.asn_relay_web_key_publish($1::uuid, $2::uuid, $3)`, [u, s, pub])
  const start = (actor, id, scope = 'view', to = 'pc1') => one(`public.asn_relay_term_view_start(p_actor => $1, p_signed_user => $2::uuid, p_id => $3::uuid, p_to_node => $4, p_window_name => '小乙', p_d_eph_pub => $5, p_d_sig => $6, p_expires_at => $7::timestamptz, p_scope => $8)`,
    [actor, U1, id, to, DPUB, DSIG, new Date(Date.now() + 9 * 60_000).toISOString(), scope])
  const pending = (node = 'pc1') => one(`public.asn_relay_term_view_pending($1)`, [node])
  const trusted = (node, pub, asker = 'pc1') => one(`public.asn_device_key_trusted($1, $2, $3)`, [asker, node, pub])
  const views = async node => rows(`select id, status, end_reason, topic, d_eph_pub, d_sig, t_eph_pub, t_sig, ended_at is not null as ended from relay.term_views where from_node = $1 order by id`, [node])
  const keyOf = async node => (await rows(`select sign_pub, platform, signed_by from relay.device_keys where node = $1`, [node]))[0] ?? null
  const set = (sql, args) => db.query(sql, args)
  return { db, one, rows, touch, nodeOf, login, publish, start, pending, trusted, views, keyOf, set }
}

async function watching(b, s, h, pub, n, input = true) {
  const node = await b.login(s, h)
  assert.deepEqual(await b.publish(s, pub), { ok: true })
  assert.ok((await b.start(node, V(n))).topic)
  if (!input) return node
  assert.ok((await b.start(node, V(n + 1), 'input')).topic)
  await b.set(`update relay.term_views set status = 'watching', t_eph_pub = $2, t_sig = $3 where id = $1`, [V(n + 1), TPUB, TSIG])
  return node
}

async function scene(include = NOW) {
  const b = await boot(include)
  const mine = await watching(b, S(1), H(1), KEY('A'), 10)
  const other = await watching(b, S(2), H(2), KEY('B'), 20, false)
  assert.ok((await b.start('pc9', V(30))).topic, '電腦看電腦的那一筆')
  return { b, mine, other }
}

const endedByWeb = (list) => list.length >= 1 && list.every(v => v.status === 'ended' && v.end_reason === 'web_ended' && v.ended
  && v.topic === null && v.d_eph_pub === null && v.d_sig === null && v.t_eph_pub === null && v.t_sig === null)
const stillOn = (list) => list.length >= 1 && list.every(v => v.status !== 'ended' && v.topic !== null)

async function verdict(b, node) {
  return { views: endedByWeb(await b.views(node)), key: (await b.keyOf(node)) === null }
}

test('#8538 驗收一：網頁交了公鑰，被看的電腦撈得到這筆，帶這把公鑰、平台 web、瀏覽器名稱，後台擔保成立', { skip }, async () => {
  const b = await boot()
  const node = await b.login(S(1))
  assert.deepEqual(await b.publish(S(1), KEY('A')), { ok: true })
  assert.deepEqual(await b.keyOf(node), { sign_pub: KEY('A'), platform: 'web', signed_by: U1 })
  assert.ok((await b.start(node, V(1))).topic)
  const name = (await b.rows(`select name from relay.nodes where id = $1`, [node]))[0].name
  const [r] = (await b.pending()).requests
  assert.deepEqual([r.id, r.from_node, r.from_name, r.from_pub, r.from_platform], [V(1), node, name, KEY('A'), 'web'])
  assert.equal(await b.trusted(node, KEY('A')), true)
  assert.equal(await b.trusted(node, KEY('A'), 'pc2'), false, '別的帳號的電腦不認')
})

test('#8538 驗收一：沒交公鑰撈不到；同一筆登入再交就取代，舊的不再被認', { skip }, async () => {
  const b = await boot()
  const node = await b.login(S(1))
  assert.ok((await b.start(node, V(1))).topic)
  assert.deepEqual((await b.pending()).requests, [], '沒交公鑰的網頁請求，被看的電腦撈不到')
  await b.publish(S(1), KEY('A'))
  await b.publish(S(1), KEY('C'))
  assert.equal((await b.rows(`select count(*)::int n from relay.device_keys where node = $1`, [node]))[0].n, 1, '一次登入一把')
  assert.equal(await b.trusted(node, KEY('A')), false)
  assert.equal(await b.trusted(node, KEY('C')), true)
  assert.equal((await b.pending()).requests[0].from_pub, KEY('C'))
})

test('#8538 驗收一：換了登入（同一個瀏覽器新登入），舊登入的公鑰刪掉、觀看結束；新登入沒交前撈不到，交了也不認舊公鑰', { skip }, async () => {
  const b = await boot()
  const old = await watching(b, S(1), H(1), KEY('A'), 10)
  const node = await b.login(S(2), H(1))
  assert.notEqual(node, old)
  assert.deepEqual(await verdict(b, old), { views: true, key: true })
  assert.ok((await b.start(node, V(20))).topic)
  assert.deepEqual((await b.pending()).requests, [])
  await b.publish(S(2), KEY('B'))
  assert.deepEqual((await b.pending()).requests.map(r => [r.from_node, r.from_pub]), [[node, KEY('B')]])
  assert.equal(await b.trusted(node, KEY('A')), false)
  assert.equal(await b.trusted(old, KEY('A')), false)
})

const ENDINGS = {
  網頁按登出: async (b, s) => b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, await b.nodeOf(s)]),
  設備頁登出一筆: async (b, s) => b.one(`public.asn_relay_device_web_logout($1::uuid, 'pc9', $2, false)`, [U1, await b.nodeOf(s)]),
  閒置: async (b, s, h) => { await b.set(`update relay.web_sessions set last_seen_at = now() - interval '5 hours' where session_id = $1`, [s]); return b.touch(s, h) },
  滿十四天: async (b, s, h) => { await b.set(`update relay.web_sessions set first_seen_at = now() - interval '15 days' where session_id = $1`, [s]); return b.touch(s, h) },
  被新登入取代: async (b, s, h) => b.touch(S(9), h),
  排程清理閒置: async (b, s) => { await b.set(`update relay.web_sessions set last_seen_at = now() - interval '5 hours' where session_id = $1`, [s]); return b.one(`public.asn_relay_web_sessions_purge()`) },
  排程清理滿十四天: async (b, s) => { await b.set(`update relay.web_sessions set first_seen_at = now() - interval '15 days' where session_id = $1`, [s]); return b.one(`public.asn_relay_web_sessions_purge()`) },
}

for (const [name, end] of Object.entries(ENDINGS)) {
  test(`#8538 驗收二（${name}）：這個網頁的看畫面與打字都結束、原因 web_ended、一次性欄位清掉、金鑰刪掉；別的網頁與電腦看電腦不受影響；對照舊程式不會結束`, { skip }, async () => {
    const { b, mine, other } = await scene()
    await end(b, S(1), H(1))
    assert.deepEqual(await verdict(b, mine), { views: true, key: true })
    assert.ok(stillOn(await b.views(other)), '別的網頁照常')
    assert.equal((await b.keyOf(other)).sign_pub, KEY('B'))
    assert.ok(stillOn(await b.views('pc9')), '電腦看電腦照常')
    const o = await scene(OLD)
    await end(o.b, S(1), H(1))
    assert.equal(stillOn(await o.b.views(o.mine)), true, '舊程式：觀看還在')
  })
}

for (const [name, end] of Object.entries({
  網頁登出全部: b => b.one(`public.asn_relay_web_logout_all($1::uuid)`, [U1]),
  設備頁登出全部: b => b.one(`public.asn_relay_device_web_logout($1::uuid, 'pc9', null, true)`, [U1]),
})) {
  test(`#8538 驗收二（${name}）：每個網頁的觀看都結束、金鑰都刪掉；電腦看電腦不受影響；對照舊程式不會結束`, { skip }, async () => {
    const { b, mine, other } = await scene()
    await end(b)
    assert.deepEqual(await verdict(b, mine), { views: true, key: true })
    assert.deepEqual(await verdict(b, other), { views: true, key: true })
    assert.ok(stillOn(await b.views('pc9')))
    assert.equal((await b.keyOf('pc1')).sign_pub, KEY('P'), '被看的電腦的金鑰不動')
    const o = await scene(OLD)
    await end(o.b)
    assert.equal(stillOn(await o.b.views(o.mine)), true, '舊程式：觀看還在')
  })
}

async function pinScene(include = NOW) {
  const b = await boot(include)
  const nodes = []
  for (const [s, h, pub, n, input] of [[S(1), H(1), KEY('A'), 10, true], [S(2), H(2), KEY('B'), 20, false]]) {
    await b.touch(s, h, U1, true)
    const r = await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, $3, $4)`, [U1, s, nodes.length ? 'open' : 'set', PIN])
    assert.equal(r.ok, true, JSON.stringify(r))
    nodes.push(await watching(b, s, h, pub, n, input))
  }
  assert.ok((await b.start('pc9', V(30))).topic)
  return { b, mine: nodes[0], other: nodes[1] }
}

const LOCKS = {
  網頁按鎖住: { end: b => b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'lock')`, [U1, S(1)]), both: false },
  有PIN閒置鎖住: { end: async b => { await b.set(`update relay.web_sessions set last_seen_at = now() - interval '5 hours' where session_id = $1`, [S(1)]); return b.touch(S(1), H(1), U1, true) }, both: false },
  改PIN鎖住其他網頁: { end: b => b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'set', $3, $4)`, [U1, S(2), NEW_PIN, PIN]), both: false },
  設備頁設PIN鎖住全部: { end: b => b.one(`public.asn_relay_device_web_pin_set($1::uuid, 'pc9', $2)`, [U1, NEW_PIN]), both: true },
}

for (const [name, { end, both }] of Object.entries(LOCKS)) {
  test(`#8538 驗收二（${name}）：鎖住的網頁觀看結束、金鑰刪掉；沒鎖的與電腦看電腦照常；對照舊程式不會結束`, { skip }, async () => {
    const { b, mine, other } = await pinScene()
    await end(b)
    assert.equal((await b.rows(`select opened_at from relay.web_sessions where session_id = $1`, [S(1)]))[0].opened_at, null, '真的鎖住了')
    assert.deepEqual(await verdict(b, mine), { views: true, key: true })
    if (both) assert.deepEqual(await verdict(b, other), { views: true, key: true })
    else assert.ok(stillOn(await b.views(other)) && (await b.keyOf(other)) !== null, '沒鎖的照常')
    assert.ok(stillOn(await b.views('pc9')))
    const o = await pinScene(OLD)
    await end(o.b)
    assert.equal(stillOn(await o.b.views(o.mine)), true, '舊程式：觀看還在')
  })
}

test('#8538 鎖住的網頁交不了公鑰；輸入 PIN 打開後再交就可以', { skip }, async () => {
  const { b, mine } = await pinScene()
  await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'lock')`, [U1, S(1)])
  assert.deepEqual(await b.publish(S(1), KEY('C')), { error: 'locked' })
  assert.equal(await b.keyOf(mine), null)
  assert.equal((await b.one(`public.asn_relay_web_pin($1::uuid, $2::uuid, 'open', $3)`, [U1, S(1), PIN])).ok, true)
  assert.deepEqual(await b.publish(S(1), KEY('C')), { ok: true })
})

test('#8538 停用的網頁節點交不了公鑰，原本那把也不會被換掉', { skip }, async () => {
  for (const status of ['revoked', 'left']) {
    const b = await boot()
    const node = await b.login(S(1))
    assert.deepEqual(await b.publish(S(1), KEY('A')), { ok: true })
    await b.set(`update relay.nodes set status = $2 where id = $1`, [node, status])
    assert.deepEqual(await b.publish(S(1), KEY('C')), { error: 'forbidden' }, status)
    assert.equal((await b.keyOf(node)).sign_pub, KEY('A'), status)
    await b.db.close()
  }
})

test('#8538 網頁登入失效時，已經結束的觀看保留原本的結束原因與時間，還在進行的才改成 web_ended', { skip }, async () => {
  const b = await boot()
  const node = await watching(b, S(1), H(1), KEY('A'), 10)
  assert.deepEqual(await b.one(`public.asn_relay_term_view_stop('pc1', $1::uuid, 'target_ended')`, [V(10)]), { ok: true })
  const done = async () => (await b.rows(`select status, end_reason, ended_at::text from relay.term_views where id = $1`, [V(10)]))[0]
  const before = await done()
  assert.deepEqual([before.status, before.end_reason], ['ended', 'target_ended'])
  await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, node])
  assert.deepEqual(await done(), before, '已經結束的那筆不動')
  assert.ok(endedByWeb((await b.views(node)).filter(v => v.id === V(11))), '還在打字的那筆改成 web_ended')
})

test('#8538 驗收三：別人的網頁登入、已登出、節點已撤銷、不是網頁節點、格式不對都交不了，也不會寫進任何一列', { skip }, async () => {
  const b = await boot()
  const node = await b.login(S(1))
  const other = await b.login(S(5), H(5), U2)
  const count = async () => (await b.rows(`select count(*)::int n from relay.device_keys where platform = 'web'`))[0].n
  assert.deepEqual(await b.publish(S(1), KEY('A'), U2), { error: 'not_found' }, '拿別人的登入')
  assert.deepEqual(await b.publish(S(5), KEY('A'), U1), { error: 'not_found' })
  for (const bad of ['', 'x'.repeat(42), 'x'.repeat(44), 'a+b'.padEnd(43, 'c'), null]) assert.deepEqual(await b.publish(S(1), bad), { error: 'bad_request' }, String(bad))
  await b.set(`update relay.nodes set status = 'revoked' where id = $1`, [node])
  assert.deepEqual(await b.publish(S(1), KEY('A')), { error: 'forbidden' }, '節點已撤銷')
  await b.set(`update relay.nodes set status = 'active' where id = $1`, [node])
  await b.set(`update relay.web_sessions set node_id = 'pc9' where session_id = $1`, [S(1)])
  assert.deepEqual(await b.publish(S(1), KEY('A')), { error: 'forbidden' }, '不是網頁節點')
  assert.equal((await b.keyOf('pc9')).sign_pub, KEY('Q'), '電腦的金鑰沒被蓋掉')
  await b.set(`update relay.web_sessions set node_id = $2 where session_id = $1`, [S(1), other])
  assert.deepEqual(await b.publish(S(1), KEY('A')), { error: 'forbidden' }, '登入記錄指到別人帳號的網頁節點')
  assert.equal(await b.keyOf(other), null)
  await b.set(`update relay.web_sessions set node_id = $2 where session_id = $1`, [S(1), node])
  await b.one(`public.asn_relay_web_logout_one($1::uuid, $2)`, [U1, node])
  assert.deepEqual(await b.publish(S(1), KEY('A')), { error: 'not_found' }, '已登出')
  assert.equal(await count(), 0)
  assert.deepEqual(await b.publish(S(5), KEY('A'), U2), { ok: true }, '別人自己的登入照常')
  assert.equal((await b.keyOf(other)).signed_by, U2)
})

test('#8538 驗收四：電腦與手機看畫面，撈請求回的內容跟改之前一模一樣（沒有在線回報也不擋）', { skip }, async () => {
  const run = async include => {
    const b = await boot(include, null)
    for (const [actor, n] of [['pc9', 1], ['ph1', 2]]) assert.ok((await b.start(actor, V(n))).topic, actor)
    return (await b.pending()).requests.map(({ topic, expires_s, ...r }) => r)
  }
  const now = await run(NOW)
  assert.deepEqual(now.map(r => r.from_platform), ['desktop', 'android'])
  assert.deepEqual(now, await run(OLD))
})

test('#8538 驗收四：被看的電腦自己回報結束，不能用 web_ended', { skip }, async () => {
  const { b } = await scene()
  assert.deepEqual(await b.one(`public.asn_relay_term_view_stop('pc1', $1::uuid, 'web_ended')`, [V(10)]), { error: 'bad_request' })
  assert.deepEqual(await b.one(`public.asn_relay_term_view_stop('pc1', $1::uuid, 'target_ended')`, [V(10)]), { ok: true })
})

test('#8538 舊版電腦（乙）：網頁發起時，被看的電腦最近回報的版本比 0.4.24 舊或查不到就回 unsupported；電腦看電腦不看版本', { skip }, async () => {
  const cases = [[null, 'unsupported'], ['0.4.23', 'unsupported'], ['0.3.99', 'unsupported'], ['0.4.24', 'ok'], ['0.4.25-beta.1', 'ok'], ['0.5.0', 'ok'], ['1.0.0', 'ok']]
  for (const [version, want] of cases) {
    const b = await boot(NOW, version)
    const node = await b.login(S(1))
    await b.publish(S(1), KEY('A'))
    const r = await b.start(node, V(1))
    assert.equal(r.error ?? (r.topic ? 'ok' : 'none'), want, String(version))
    assert.ok((await b.start('pc9', V(2))).topic, `${version}：電腦看電腦照常`)
    await b.db.close()
  }
})

test('#8538 舊版電腦（乙）：看最近一筆電腦本身的回報；雲端代理那種回報不算；已經建立的請求，電腦退回舊版就不交給它', { skip }, async () => {
  const b = await boot(NOW, null)
  const node = await b.login(S(1))
  await b.publish(S(1), KEY('A'))
  const report = (w, version, ago, kind = null) => b.set(`insert into relay.asn_presence(node, window_name, version, status, kind, updated_at) values ('pc1', $1, $2, 'online', $3, now() - $4::interval)
    on conflict (node, window_name) do update set version = excluded.version, kind = excluded.kind, updated_at = excluded.updated_at`, [w, version, kind, ago])
  await report('雲端', '9.9.9', '1 second', 'headless')
  assert.equal((await b.start(node, V(1))).error, 'unsupported', '雲端代理的版本不算')
  await report('小甲', '0.4.23', '1 hour'); await report('小乙', '0.4.24', '1 minute')
  assert.ok((await b.start(node, V(2))).topic, '最近一筆是新版')
  assert.ok((await b.start('pc9', V(3))).topic)
  assert.deepEqual((await b.pending()).requests.map(r => r.id).sort(), [V(2), V(3)])
  await report('小甲', '0.4.23', '1 second')
  assert.deepEqual((await b.pending()).requests.map(r => r.id), [V(3)], '最近一筆變舊版：網頁那筆先不交，電腦那筆照常')
})
