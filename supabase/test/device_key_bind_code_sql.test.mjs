import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { handleDevicePairAction, DEVICE_PAIR_ACTIONS } from '../functions/_shared/device_pair.ts'
import { handleDeviceCodeAction, userCodeHash, BIND_EXPIRES_IN_SECONDS } from '../functions/_shared/device_code.ts'
import { WEB_DENIED_ACTIONS, WEB_ALLOWED_ACTIONS } from '../functions/_shared/web_session.ts'

const DIR = new URL('../migrations/', import.meta.url)
const OWN = '20261216060000_device_key_bind_code.sql'
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(OWN)

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const H = 'hdl1a1', Z = 'hom7a1', CL = 'cld1a1', WB = 'web1a1', AN = 'and1a1', Q = 'qqq3c4', NL = 'nul1a1'
const A = 'a'.repeat(43), B = 'b'.repeat(43)
const sha = async s => (await import('node:crypto')).createHash('sha256').update(s).digest('hex')

closeAtEnd()

async function boot() {
  const db = track(await PGlite.after([`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`, ...files.map(read)]))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, kind, platform, created_via) values
      ('${H}', '無頭機', 'k1', 'bell-h', 'member', '${T1}', '${U1}', 'active', '無頭機', 'other', 'linux', 'device-code'),
      ('${Z}', '家用機', 'k2', 'bell-z', 'member', '${T1}', '${U1}', 'active', '電腦', 'other', 'windows', 'claim-existing'),
      ('${CL}', '雲端', 'k3', 'bell-c', 'member', '${T1}', '${U1}', 'active', '雲端代理', 'cloud', null, 'cloud-invite'),
      ('${AN}', '手機', 'k4', 'bell-a', 'member', '${T1}', '${U1}', 'active', '手機', 'other', 'android', 'device-code'),
      ('${NL}', '舊節點', 'k5', 'bell-n', 'member', '${T1}', '${U1}', 'active', '舊', 'other', null, null),
      ('${Q}', '財務室', 'k6', 'bell-q', 'member', '${T2}', '${U2}', 'active', '無頭機', 'other', 'linux', 'device-code');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, kind, platform, created_via) values
      ('${WB}', '網頁', 'web:x', 'bell-w', 'member', '${T1}', '${U1}', 'active', '網頁', 'web', 'web', 'web-login');`)
  return db
}
async function rpc(db, fn, args = {}) {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
const dbRpc = db => async (fn, args) => {
  try { return { data: await rpc(db, fn, args), error: null } } catch (e) { return { data: null, error: e } }
}
const bindStart = (db, node, pub = A, hash = 'uh-' + Math.random()) => rpc(db, 'asn_device_key_bind_start', { p_node: node, p_sign_pub: pub, p_user_hash: hash })
const peek = (db, user, hash) => rpc(db, 'asn_device_code_peek', { p_user: user, p_user_hash: hash })
const approve = (db, user, hash, bind = true, name = null) =>
  rpc(db, 'asn_device_code_approve', { p_user: user, p_user_hash: hash, p_node_id: null, p_name: name, p_bell_topic: 'bell-new', ...(bind ? { p_bind: true } : {}) })
const keyRow = async (db, node) => (await db.query(`select sign_pub, signed_by from relay.device_keys where node = '${node}'`)).rows[0]
const codeStatus = async (db, hash) => (await db.query('select status from relay.device_codes where user_hash = $1', [hash])).rows[0]?.status
const mails = async db => (await db.query(`select body from relay.messages where kind = 'notice:device_key' order by created_at`)).rows.map(r => r.body)
const U1_ = { id: U1, email: null, name: null }
const DOWN = fs.readFileSync(new URL('../rollback/20261216060000_device_key_bind_code_down.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('排在既有的後面；檔案只授權 service_role、不給 anon／authenticated', () => {
  assert.ok(files.at(-1) >= OWN, files.at(-1))
  assert.ok(files.includes(OWN))
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  for (const f of ['asn_device_key_bind_start(text, text, text)', 'asn_device_code_start(text, text, text, integer, text, text, text, text, text)', 'asn_device_code_approve(uuid, text, text, text, text, text, text, boolean)']) {
    const esc = f.replace(/[()]/g, m => '\\' + m)
    assert.match(mig, new RegExp(`revoke all on function public\\.${esc} from public, anon, authenticated;`), f)
    assert.match(mig, new RegExp(`grant execute on function public\\.${esc} to service_role;`), f)
  }
  assert.ok(fs.existsSync(new URL('../rollback/20261216060000_device_key_bind_code_down.sql', import.meta.url)))
})

test('靜態：換金鑰通知文字與上一版逐字相同；signed 的判定含「列上公鑰＝這次上傳的公鑰」', () => {
  const prev = read('20261216050000_device_key_signed.sql')
  const pick = s => s.match(/'：換了裝置金鑰'[\s\S]*?interval '1 hour'\);/)[0]
  assert.equal(pick(mig), pick(prev))
  assert.match(mig, /v_now_pub = p_sign_pub and public\.asn_user_owns_node\(v_now_signer, p_node\)/)
})

test('靜態：綁定碼的對象來源只在一處定義，其他地方不再寫死來源字串', () => {
  const body = mig.replace(/create or replace function relay\.asn_device_key_bind_targets\(\)[\s\S]*?\$function\$;/, '')
  const bindFns = body.match(/create or replace function relay\.asn_device_key_bind_target_ok[\s\S]*?\$function\$;/)[0]
  assert.doesNotMatch(bindFns, /'(cloud-invite|claim-existing|login-device|web-login)'/)
  assert.match(mig, /select array\['device-code'\]::text\[\]/)
})

test('實跑：可綁定的對象白名單只有 device-code；cloud、web、android、登入型、claim-existing、空值都拒', { skip }, async () => {
  const db = await boot()
  assert.deepEqual((await db.query('select relay.asn_device_key_bind_targets() r')).rows[0].r, ['device-code'])
  assert.equal((await bindStart(db, H)).error, undefined)
  for (const n of [Z, CL, WB, AN, NL]) assert.equal((await bindStart(db, n)).error, 'not_allowed', n)
  assert.equal((await bindStart(db, 'nothere')).error, 'not_allowed')
  await db.exec(`update relay.nodes set created_via = 'login-device' where id = '${Z}'`)
  assert.equal((await bindStart(db, Z)).error, 'not_allowed', 'login-device')
  await db.exec(`update relay.nodes set status = 'left' where id = '${H}'`)
  assert.equal((await bindStart(db, H, A, 'h2')).error, 'not_allowed', '已離開')
})

test('實跑：已有帶證明的列且來源不是 device-code 的也拒（把清單放寬後仍成立）', { skip }, async () => {
  const db = await boot()
  await db.exec(`create or replace function relay.asn_device_key_bind_targets() returns text[] language sql immutable as $$ select array['device-code','claim-existing']::text[] $$`)
  assert.equal((await bindStart(db, Z)).error, undefined, '尚無帶證明的列時，清單內的可以')
  await rpc(db, 'asn_relay_device_key_publish_signed', { p_node: Z, p_sign_pub: A, p_platform: 'desktop', p_signed_user: U1 })
  assert.equal((await bindStart(db, Z, B, 'h3')).error, 'not_allowed')
  await rpc(db, 'asn_relay_device_key_publish_signed', { p_node: H, p_sign_pub: A, p_platform: 'desktop', p_signed_user: U1 })
  assert.equal((await bindStart(db, H, B, 'h4')).error, undefined, 'device-code 的可以換鑰匙')
})

test('實跑：每節點每小時最多 5 次；同節點同時只留一筆等待中的；格式錯拒絕', { skip }, async () => {
  const db = await boot()
  for (let i = 0; i < 5; i++) assert.equal((await bindStart(db, H, A, 'r' + i)).error, undefined)
  assert.equal((await bindStart(db, H, A, 'r5')).error, 'rate_limited')
  assert.equal((await bindStart(db, Q, A, 'q0')).error, undefined, '別的節點不受影響')
  assert.equal((await db.query(`select count(*)::int n from relay.device_codes where for_node = '${H}' and status = 'pending'`)).rows[0].n, 1)
  assert.equal(await codeStatus(db, 'r0'), 'expired')
  assert.equal((await bindStart(db, Q, 'short', 'q1')).error, 'bad_request')
  const s = await bindStart(db, Q, A, 'q2')
  assert.equal((await bindStart(db, Q, A, 'q2')).error, 'collision')
  const ms = Date.parse(s.expires_at) - Date.now()
  assert.ok(ms > 9 * 60_000 && ms <= 10 * 60_000)
})

test('實跑：peek 回 kind=bind 與後台的節點名稱；非本人的節點、不合格的節點一律當 invalid_code 並計次', { skip }, async () => {
  const db = await boot()
  await bindStart(db, H, A, 'p1')
  const p = await peek(db, U1, 'p1')
  assert.equal(p.kind, 'bind'); assert.equal(p.name, '無頭機'); assert.equal(p.replaces_key, false)
  assert.equal(JSON.stringify(p).includes(A), false, '不回公鑰')
  assert.equal((await peek(db, U2, 'p1')).error, 'invalid_code')
  assert.equal((await db.query(`select count(*)::int n from relay.device_code_attempts where user_id = '${U2}'`)).rows[0].n, 1)
  await rpc(db, 'asn_relay_device_key_publish_signed', { p_node: H, p_sign_pub: B, p_platform: 'desktop', p_signed_user: null })
  assert.equal((await peek(db, U1, 'p1')).replaces_key, true)
  await db.exec(`update relay.nodes set created_via = 'claim-existing' where id = '${H}'`)
  assert.equal((await peek(db, U1, 'p1')).error, 'invalid_code')
})

test('實跑：approve 沒帶 bind 一律 invalid_code，不消耗短碼、不寫公鑰；帶 bind 才標成本人並標 consumed、不給裝置碼', { skip }, async () => {
  const db = await boot()
  await bindStart(db, H, A, 'a1')
  assert.equal((await approve(db, U1, 'a1', false, '隨便')).error, 'invalid_code')
  assert.equal(await codeStatus(db, 'a1'), 'pending')
  assert.equal(await keyRow(db, H), undefined)
  const r = await approve(db, U1, 'a1', true)
  assert.deepEqual([r.id, r.name, r.kind, r.signed], [H, '無頭機', 'bind', true])
  assert.deepEqual(await keyRow(db, H), { sign_pub: A, signed_by: U1 })
  assert.equal(await codeStatus(db, 'a1'), 'consumed')
  assert.equal((await db.query(`select node_id from relay.device_codes where user_hash = 'a1'`)).rows[0].node_id, H)
  assert.deepEqual(await approve(db, U1, 'a1', true), { ...r, bell_topics: [] })
  assert.equal((await approve(db, U1, 'a1', false)).error, 'invalid_code')
  assert.equal((await approve(db, U2, 'a1', true)).error, 'invalid_code')
  await db.exec(`update relay.device_keys set sign_pub = '${B}' where node = '${H}'`)
  assert.equal((await approve(db, U1, 'a1', true)).error, 'invalid_code')
  assert.equal((await db.query(`select count(*)::int n from relay.nodes`)).rows[0].n, 7, '不新建節點')
  const dh = (await db.query(`select device_hash from relay.device_codes where user_hash = 'a1'`)).rows[0].device_hash
  assert.deepEqual(await rpc(db, 'asn_device_code_poll', { p_device_hash: dh, p_key_hash: 'KH' }), { status: 'expired' })
})

test('實跑：別人的帳號核准不了；綁的是建立時凍結的公鑰；換鑰匙會寄通知並回要敲的門鈴', { skip }, async () => {
  const db = await boot()
  await bindStart(db, H, A, 'f1')
  assert.equal((await approve(db, U2, 'f1', true)).error, 'invalid_code')
  assert.equal(await keyRow(db, H), undefined)
  await rpc(db, 'asn_relay_device_key_publish', { p_node: H, p_sign_pub: B, p_platform: 'desktop' })
  const r = await approve(db, U1, 'f1', true)
  assert.deepEqual(await keyRow(db, H), { sign_pub: A, signed_by: U1 }, '不是現在登記的那把、也不是別的')
  assert.ok(Array.isArray(r.bell_topics) && r.bell_topics.length >= 0)
  await bindStart(db, H, B, 'f2')
  await approve(db, U1, 'f2', true)
  assert.deepEqual(await keyRow(db, H), { sign_pub: B, signed_by: U1 })
  const m = await mails(db)
  assert.ok(m.length >= 1)
  assert.match(m[0], /換了裝置金鑰/)
})

test('實跑：核准當下節點若已不合格（來源改了、離開了）就失敗，不寫公鑰', { skip }, async () => {
  const db = await boot()
  await bindStart(db, H, A, 't1')
  await db.exec(`update relay.nodes set created_via = 'login-device' where id = '${H}'`)
  assert.equal((await approve(db, U1, 't1', true)).error, 'invalid_code')
  assert.equal(await keyRow(db, H), undefined)
  assert.equal(await codeStatus(db, 't1'), 'pending')
})

test('實跑：輸錯計次沿用（同帳號 5 次擋）', { skip }, async () => {
  const db = await boot()
  for (let i = 0; i < 5; i++) assert.equal((await approve(db, U1, 'nope' + i, true)).error, 'invalid_code')
  assert.equal((await approve(db, U1, 'nope', true)).error, 'rate_limited')
})

test('實跑：poll 對綁定碼不發金鑰（即使被硬標成已核准）', { skip }, async () => {
  const db = await boot()
  await db.exec(`update relay.nodes set key_hash = 'pending:zz' where id = '${H}'`)
  await db.exec(`insert into relay.device_codes (device_hash, user_hash, ip_hash, for_node, for_pub, status, node_id, bell_topic)
    values ('dh-x', 'uh-x', 'bind:${H}', '${H}', '${A}', 'approved', '${H}', 'b')`)
  assert.deepEqual(await rpc(db, 'asn_device_code_poll', { p_device_hash: 'dh-x', p_key_hash: 'KH' }), { status: 'expired' })
  assert.equal((await db.query(`select key_hash from relay.nodes where id = '${H}'`)).rows[0].key_hash, 'pending:zz')
})

test('實跑：新加入——start 帶公鑰，核准後節點一併標成本人；雲端的公鑰一律忽略；格式錯拒絕', { skip }, async () => {
  const db = await boot()
  const start = (dev, usr, extra = []) => rpc(db, 'asn_device_code_start', { p_ip_hash: 'ip' + dev, p_device_hash: dev, p_user_hash: usr, ...Object.fromEntries(extra) })
  assert.equal((await start('d1', 'u1', [['p_sign_pub', A]])).error, undefined)
  assert.equal((await start('d2', 'u2', [['p_sign_pub', 'bad']])).error, 'bad_request')
  const a = await approve(db, U1, 'u1', false, '新機')
  assert.equal(a.kind, 'host')
  assert.deepEqual(await keyRow(db, a.id), { sign_pub: A, signed_by: U1 })
  assert.equal((await rpc(db, 'asn_device_code_poll', { p_device_hash: 'd1', p_key_hash: 'KH' })).status, 'approved')
  assert.equal((await start('d3', 'u3', [['p_kind', 'cloud'], ['p_label', '雲'], ['p_sign_pub', A]])).error, undefined)
  assert.equal((await db.query(`select for_pub from relay.device_codes where user_hash = 'u3'`)).rows[0].for_pub, null)
  const c = await approve(db, U1, 'u3', false)
  assert.equal(await keyRow(db, c.id), undefined)
  await start('d4', 'u4')
  const n = await approve(db, U1, 'u4', false, '舊式')
  assert.equal(await keyRow(db, n.id), undefined, '沒帶公鑰＝照舊')
})

test('實跑：核准了卻沒人領的節點被清掃時，一併刪它的 device_keys', { skip }, async () => {
  const db = await boot()
  await rpc(db, 'asn_device_code_start', { p_ip_hash: 'i', p_device_hash: 'dd', p_user_hash: 'uu', p_sign_pub: A })
  const a = await approve(db, U1, 'uu', false, '新機')
  assert.ok(await keyRow(db, a.id))
  await db.exec(`update relay.device_codes set expires_at = now() - interval '1 minute'`)
  await db.exec('select relay.asn_device_code_sweep()')
  assert.equal((await db.query(`select status from relay.nodes where id = '${a.id}'`)).rows[0].status, 'left')
  assert.equal(await keyRow(db, a.id), undefined)
  assert.ok(await keyRow(db, H) === undefined)
})

test('實跑：publish_signed 回 signed；沒簽章不降級、補簽會變真', { skip }, async () => {
  const db = await boot()
  const pub = (pubkey, user) => rpc(db, 'asn_relay_device_key_publish_signed', { p_node: H, p_sign_pub: pubkey, p_platform: 'desktop', p_signed_user: user })
  assert.equal((await pub(A, null)).signed, false)
  assert.equal((await pub(A, U1)).signed, true)
  assert.equal((await pub(A, null)).signed, true)
  assert.equal((await pub(A, U2)).signed, true, '別人的簽章當沒簽章，但列上原本就帶證明')
  assert.equal((await pub(B, U1)).signed, true)
})

test('端到端（真的 Edge 處理函式＋資料庫）：要碼、預覽、舊核准端失敗、新核准端成功', { skip }, async () => {
  const db = await boot()
  const rung = []
  const pairDeps = { rpc: dbRpc(db), ring: async t => rung.push(t), newUserCode: () => 'ABCD-2345', sha256Hex: sha }
  const codeDeps = { rpc: dbRpc(db), verifyJwt: async () => U1_, sha256Hex: sha, newCodes: () => ({ userCode: 'x', deviceCode: 'y' }), newSecrets: () => ({ key: 'k', bellTopic: 'bell-e2e' }), ring: async t => rung.push(t) }
  const act = (action, body) => handleDeviceCodeAction(codeDeps, action, { ip: 'i', authHeader: 'Bearer good-token-good-token-good', body })
  const s = await handleDevicePairAction(pairDeps, { id: H }, 'device_key_bind_start', { sign_pub: A, node: Q, p_node: Q }, null)
  assert.equal(s.status, 200)
  assert.deepEqual(s.body, { user_code: 'ABCD-2345', expires_in: 600 }, '只回碼，不給核准網址（#4161）')
  assert.equal((await db.query(`select for_node from relay.device_codes`)).rows[0].for_node, H, '節點只取自金鑰')
  assert.equal((await handleDevicePairAction(pairDeps, { id: AN }, 'device_key_bind_start', { sign_pub: A }, null)).status, 403)
  const p = await act('device_code_peek', { user_code: 'abcd 2345' })
  assert.deepEqual([p.status, p.body.kind, p.body.name, p.body.replaces_key], [200, 'bind', '無頭機', false])
  const old = await act('device_code_approve', { user_code: 'ABCD-2345', name: '隨便填' })
  assert.deepEqual([old.status, old.body.error], [404, 'invalid_code'])
  assert.equal(await keyRow(db, H), undefined)
  const ok = await act('device_code_approve', { user_code: 'ABCD-2345', bind: true })
  assert.deepEqual([ok.status, ok.body.kind, ok.body.signed, ok.body.id], [200, 'bind', true, H])
  assert.deepEqual(await keyRow(db, H), { sign_pub: A, signed_by: U1 })
  const up = await handleDevicePairAction(pairDeps, { id: H }, 'device_key_publish', { sign_pub: A }, null)
  assert.deepEqual(up.body, { ok: true, signed: true })
  const other = await handleDevicePairAction(pairDeps, { id: H }, 'device_key_publish', { sign_pub: B }, null)
  assert.equal(other.status, 409)
  assert.equal(other.body.error, 'sign_required')
  pairDeps.newUserCode = () => 'WXYZ-2345'
  assert.equal((await handleDevicePairAction(pairDeps, { id: H }, 'device_key_bind_start', { sign_pub: B }, null)).status, 200)
  rung.length = 0
  assert.equal((await act('device_code_approve', { user_code: 'WXYZ-2345', bind: true })).status, 200)
  assert.deepEqual(await keyRow(db, H), { sign_pub: B, signed_by: U1 })
  assert.ok(rung.length >= 1, '換鑰匙通知要敲門鈴')
  assert.equal(await userCodeHash(sha, 'ABCD-2345'), await sha('dc-user:ABCD-2345'))
})

test('端到端：新加入帶公鑰、雲端忽略、公鑰格式錯 400', async () => {
  const log = []
  const deps = { rpc: async (fn, a) => { log.push(a); return { data: { expires_at: 'x', interval: 5 }, error: null } }, verifyJwt: async () => null, sha256Hex: sha, newCodes: () => ({ userCode: 'ABCD-2345', deviceCode: 'DEV' }), newSecrets: () => ({ key: 'k', bellTopic: 'b' }) }
  const go = body => handleDeviceCodeAction(deps, 'device_code_start', { ip: 'i', authHeader: null, body })
  assert.equal((await go({ sign_pub: A })).status, 200)
  assert.equal(log.at(-1).p_sign_pub, A)
  assert.equal((await go({ kind: 'cloud', name: '雲', sign_pub: A })).status, 200)
  assert.equal('p_sign_pub' in log.at(-1), false, '雲端的公鑰不轉給資料庫')
  assert.equal((await go({ kind: 'cloud', sign_pub: A })).status, 200)
  assert.equal('p_sign_pub' in log.at(-1), false, '雲端沒帶名字也一樣')
  assert.equal((await go({ sign_pub: 'bad' })).status, 400)
  assert.equal((await go({})).status, 200)
  assert.equal('p_sign_pub' in log.at(-1), false)
})

test('守門：新動作在 DEVICE_PAIR_ACTIONS、網頁禁止清單（不在放行清單）；index.ts 把短碼產生器接進去、且動作排在節點金鑰驗證之後', () => {
  assert.ok(DEVICE_PAIR_ACTIONS.has('device_key_bind_start'))
  assert.ok(WEB_DENIED_ACTIONS.has('device_key_bind_start'))
  assert.ok(!WEB_ALLOWED_ACTIONS.has('device_key_bind_start'))
  const src = fs.readFileSync(new URL('../functions/relay/index.ts', import.meta.url), 'utf8')
  assert.match(src, /newUserCode: randomUserCode, sha256Hex/)
  assert.ok(src.indexOf('DEVICE_PAIR_ACTIONS.has(action)') > src.indexOf('const key = web ? null : req.headers.get("x-relay-key")'), '綁定短碼要節點金鑰')
  assert.match(src, /newSecrets: accountDeps\.newSecrets, ring \}/)
})

test('綁定短碼的有效期有自己的常數，數值與資料庫的 10 分鐘一致，且不借用雲端的常數', () => {
  assert.equal(BIND_EXPIRES_IN_SECONDS, 600)
  const pair = fs.readFileSync(new URL('../functions/_shared/device_pair.ts', import.meta.url), 'utf8')
  assert.match(pair, /expires_in: BIND_EXPIRES_IN_SECONDS/)
  assert.doesNotMatch(pair, /CLOUD_EXPIRES_IN_SECONDS/)
  assert.match(mig, new RegExp(`now\\(\\) \\+ interval '${BIND_EXPIRES_IN_SECONDS / 60} minutes'\\)\\s+returning expires_at into v_exp;\\s+exception when unique_violation then\\s+return jsonb_build_object\\('error', 'collision'\\);\\s+end;\\s+return jsonb_build_object\\('expires_at', v_exp\\);`))
})

test('靜態：回退檔在丟欄位之前先刪掉綁定短碼', () => {
  const del = DOWN.indexOf('delete from relay.device_codes where for_node is not null;')
  assert.ok(del >= 0)
  assert.ok(del < DOWN.indexOf('drop column if exists for_node'))
  assert.ok(del < DOWN.indexOf('drop column if exists for_pub'))
})

test('實跑：跑回退檔後，還在等的綁定短碼不會變成一般主機碼', { skip }, async () => {
  const db = await boot()
  await bindStart(db, H, A, 'r1')
  await db.exec(DOWN)
  assert.equal((await db.query(`select count(*)::int n from relay.device_codes where user_hash = 'r1'`)).rows[0].n, 0)
  assert.equal((await db.query(`select count(*)::int n from relay.device_codes`)).rows[0].n, 0)
})

test('實跑：租戶停用時綁定核准失敗、不寫公鑰、不消耗短碼', { skip }, async () => {
  const db = await boot()
  await bindStart(db, H, A, 'i1')
  await db.exec(`update relay.tenants set status = 'suspended' where id = '${T1}'`)
  assert.equal((await approve(db, U1, 'i1', true)).error, 'tenant_inactive')
  assert.equal(await keyRow(db, H), undefined)
  assert.equal(await codeStatus(db, 'i1'), 'pending')
  await db.exec(`update relay.tenants set status = 'active' where id = '${T1}'`)
  assert.equal((await approve(db, U1, 'i1', true)).kind, 'bind')
})

test('守門：設備取代的動作在網頁禁止清單、不在放行清單', () => {
  assert.ok(WEB_DENIED_ACTIONS.has('device_replace'))
  assert.ok(!WEB_ALLOWED_ACTIONS.has('device_replace'))
})

test('#4251 主機的設備碼也是 10 分鐘；回退檔回到原本的 15 分鐘', { skip }, async () => {
  const db = await boot()
  const startHost = n => rpc(db, 'asn_device_code_start', { p_ip_hash: 'ip' + n, p_device_hash: 'd' + n, p_user_hash: 'u' + n })
  const minutes = async n => (await db.query(`select extract(epoch from expires_at - created_at)::int r from relay.device_codes where user_hash = 'u${n}'`)).rows[0].r / 60
  assert.equal((await startHost(1)).error, undefined)
  assert.equal(await minutes(1), 10)
  await db.exec(read('../rollback/20261216090000_device_code_ten_minutes_down.sql'))
  assert.equal((await startHost(2)).error, undefined)
  assert.equal(await minutes(2), 15)
})
