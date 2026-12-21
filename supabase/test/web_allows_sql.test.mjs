import test from 'node:test'
import assert from 'node:assert/strict'
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261221550000_web_allows.sql'
const files = migrationFiles()
const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const S1 = 'cccccccc-0000-4000-8000-000000000001'
const S2 = 'cccccccc-0000-4000-8000-000000000002'
const S3 = 'cccccccc-0000-4000-8000-000000000003'
const DEV1 = 'a'.repeat(64)
const DEV2 = 'b'.repeat(64)
const PUB = 'A'.repeat(43)
const SIG = 'B'.repeat(86)
const WATCH = { device: 'pc1', window: '工作機' }
const TYPE = { device: 'pc1', window: '工作機' }
const CODE = { code_hash: 'c'.repeat(64) }

async function boot({ phones = ['ph1'], upTo = F } = {}) {
  const db = track(new PGlite())
  await db.exec(SUPABASE_STUBS)
  for (const f of files.filter(x => x <= upTo)) await db.exec(runnable(readMigration(f)))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '別人');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('pc1', '工作機', 'k1', 'bell-pc1', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('ph1', '手機一', 'k2', 'bell-ph1', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('ph2', '手機二', 'k4', 'bell-ph2', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('ph3', '別人手機', 'k5', 'bell-ph3', 'member', '${T2}', '${U2}', 'active', '手機', 'android');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, created_via) values
      ('web1', 'Chrome', 'web:one', 'bell-web1', 'member', '${T1}', '${U1}', 'active', 'Chrome', 'web', 'web', 'web-login'),
      ('web2', 'Firefox', 'web:two', 'bell-web2', 'member', '${T1}', '${U1}', 'active', 'Firefox', 'web', 'web', 'web-login'),
      ('web3', 'Safari', 'web:three', 'bell-web3', 'member', '${T2}', '${U2}', 'active', 'Safari', 'web', 'web', 'web-login');
    insert into relay.web_sessions(user_id, session_id, device_hash, node_id) values
      ('${U1}', '${S1}', '${DEV1}', 'web1'), ('${U1}', '${S2}', '${DEV2}', 'web2'), ('${U2}', '${S3}', '${'d'.repeat(64)}', 'web3');
    insert into relay.device_keys(node, tenant_id, sign_pub, signed_by) values ('ph1', '${T1}', '${PUB}', '${U1}');`)
  for (const p of phones) await db.exec(`insert into relay.asn_presence(node, window_name, version, status) values ('${p}', 'w', '0.4.0', 'online')`)
  const rpc = async (fn, ...a) => (await db.query(`select public.${fn}(${a.map((_, i) => `$${i + 1}`).join(',')}) r`, a.map(x => (x !== null && typeof x === 'object' ? JSON.stringify(x) : x)))).rows[0].r
  const create = (kind, target, session = S1, user = U1) => rpc('asn_relay_web_allow_create', user, session, kind, JSON.stringify(target))
  const decide = (id, d = 'approve', actor = 'ph1', pub = PUB) => rpc('asn_relay_web_allow_decide', U1, actor, id, d, pub, SIG)
  const consume = (kind, target, session = S1, user = U1) => rpc('asn_relay_web_allow_consume', user, session, kind, JSON.stringify(target))
  const status = async id => (await db.query(`select status, end_reason from relay.web_allows where id = $1`, [id])).rows[0]
  const events = async id => (await db.query(`select event from relay.web_allow_events where allow_id = $1 order by id`, [id])).rows.map(r => r.event)
  return { db, rpc, create, decide, consume, status, events }
}

test('#4391 實跑：允許、拒絕兩條路，狀態與事件記錄都對', { skip }, async () => {
  const t = await boot()
  const a = await t.create('type_text', TYPE)
  assert.equal((await t.status(a.id)).status, 'pending')
  assert.deepEqual(a.phones.map(p => p.node), ['ph1'])
  assert.equal((await t.decide(a.id)).status, 'allowed')
  assert.deepEqual(await t.events(a.id), ['created', 'allowed'])
  const b = await t.create('approve_code', CODE)
  assert.equal((await t.decide(b.id, 'deny')).status, 'denied')
  assert.deepEqual(await t.events(b.id), ['created', 'denied'])
  assert.equal((await t.status(b.id)).end_reason, 'denied_by_phone')
})

test('#4391 實跑：過期（到期常數 60 秒）、取消、手機離線三種結束方式', { skip }, async () => {
  const t = await boot()
  const a = await t.create('type_text', TYPE)
  const secs = Number((await t.db.query(`select extract(epoch from expires_at - created_at) s from relay.web_allows where id = $1`, [a.id])).rows[0].s)
  assert.equal(secs, 60)
  await t.db.exec(`update relay.web_allows set expires_at = now() - interval '1 second' where id = '${a.id}'`)
  assert.equal((await t.rpc('asn_relay_web_allow_status', U1, S1, a.id)).status, 'expired')
  assert.deepEqual(await t.events(a.id), ['created', 'expired'])
  assert.equal((await t.decide(a.id)).error, 'not_found')
  const c = await t.create('approve_code', CODE)
  assert.equal((await t.rpc('asn_relay_web_allow_cancel', U1, S1, c.id)).ok, true)
  assert.equal((await t.status(c.id)).status, 'cancelled')
  assert.equal((await t.decide(c.id)).error, 'not_found')
  const off = await boot({ phones: [] })
  const r = await off.create('type_text', TYPE)
  assert.equal(r.error, 'phone_offline')
  assert.equal((await off.status(r.id)).status, 'phone_offline')
  assert.deepEqual(await off.events(r.id), ['phone_offline'])
})

test('#4391 實跑：手機超過在線門檻沒回報算不在線；別人的手機不算', { skip }, async () => {
  const t = await boot({ phones: ['ph3'] })
  assert.equal((await t.create('type_text', TYPE)).error, 'phone_offline')
  const stale = await boot()
  await stale.db.exec(`update relay.asn_presence set updated_at = now() - interval '6 minutes'`)
  assert.equal((await stale.create('type_text', TYPE)).error, 'phone_offline')
})

test('#4391 實跑：B 級用一次就沒了；C 級同一次登入內有效、換登入或登出就失效', { skip }, async () => {
  const t = await boot()
  const b = await t.create('type_text', TYPE)
  await t.decide(b.id)
  assert.equal((await t.consume('type_text', TYPE, S2)).error, 'not_allowed')
  assert.equal((await t.consume('type_text', { ...TYPE, window: '別的視窗' })).error, 'not_allowed')
  assert.equal((await t.consume('type_text', TYPE)).ok, true)
  assert.equal((await t.consume('type_text', TYPE)).error, 'not_allowed')
  assert.equal((await t.status(b.id)).status, 'used')
  const c = await t.create('watch_screen', WATCH)
  await t.decide(c.id)
  assert.equal((await t.consume('watch_screen', WATCH)).ok, true)
  assert.equal((await t.consume('watch_screen', WATCH)).ok, true)
  assert.equal((await t.consume('watch_screen', WATCH, S2)).error, 'not_allowed')
  assert.equal((await t.create('watch_screen', WATCH)).status, 'allowed')
  await t.db.exec(`update relay.web_sessions set signed_out_at = now() where session_id = '${S1}'`)
  assert.equal((await t.consume('watch_screen', WATCH)).error, 'not_allowed')
})

test('#4391 實跑：C 級允許超過十二小時就要重新問', { skip }, async () => {
  const t = await boot()
  const c = await t.create('watch_screen', WATCH)
  await t.decide(c.id)
  await t.db.exec(`update relay.web_allows set decided_at = now() - interval '12 hours 1 minute' where id = '${c.id}'`)
  assert.equal((await t.consume('watch_screen', WATCH)).error, 'not_allowed')
  assert.equal((await t.create('watch_screen', WATCH)).status, 'pending')
})

test('#4391 實跑：冷卻——帳號連 5 次、瀏覽器連 3 次被拒或過期就暫停，成功一次歸零，取較嚴的', { skip }, async () => {
  const t = await boot()
  const deny = async (target, session = S1) => {
    const r = await t.create('approve_code', target, session)
    await t.decide(r.id, 'deny')
    return r
  }
  const codes = n => ({ code_hash: String(n).repeat(64) })
  for (let i = 1; i <= 3; i++) await deny(codes(i))
  assert.equal((await t.create('approve_code', codes(4))).error, 'cooldown')
  assert.equal((await t.create('approve_code', codes(4), S2)).status, 'pending')
  await t.db.exec(`update relay.web_allows set decided_at = now() - interval '6 minutes' where device_hash = '${DEV1}'`)
  assert.equal((await t.create('approve_code', codes(4))).status, 'pending')
  const u = await boot()
  for (let i = 1; i <= 2; i++) await (async n => { const r = await u.create('approve_code', { code_hash: String(n).repeat(64) }); await u.decide(r.id, 'deny') })(i)
  const ok = await u.create('approve_code', { code_hash: '3'.repeat(64) })
  await u.decide(ok.id)
  for (let i = 4; i <= 5; i++) await (async n => { const r = await u.create('approve_code', { code_hash: String(n).repeat(64) }); await u.decide(r.id, 'deny') })(i)
  assert.equal((await u.create('approve_code', { code_hash: '6'.repeat(64) })).status, 'pending')
  const w = await boot()
  for (let i = 1; i <= 5; i++) {
    const session = i % 2 ? S1 : S2
    const r = await w.create('approve_code', { code_hash: String(i).repeat(64) }, session)
    await w.decide(r.id, 'deny')
  }
  assert.equal((await w.create('approve_code', { code_hash: '6'.repeat(64) }, S1)).error, 'cooldown')
  await w.db.exec(`update relay.web_allows set decided_at = now() - interval '11 minutes'`)
  assert.equal((await w.create('approve_code', { code_hash: '6'.repeat(64) }, S1)).status, 'pending')
})

test('#4391 實跑：同時最多 3 筆；同一件事重複發起回原本那筆；取消與離線不算失敗', { skip }, async () => {
  const t = await boot()
  const a = await t.create('approve_code', CODE)
  const again = await t.create('approve_code', CODE)
  assert.equal(again.id, a.id)
  assert.equal(again.existing, true)
  await t.create('approve_code', { code_hash: '1'.repeat(64) })
  await t.create('approve_code', { code_hash: '2'.repeat(64) })
  assert.equal((await t.create('approve_code', { code_hash: '3'.repeat(64) })).error, 'too_many')
  const u = await boot()
  for (let i = 1; i <= 6; i++) {
    const r = await u.create('approve_code', { code_hash: String(i).repeat(64) })
    await u.rpc('asn_relay_web_allow_cancel', U1, S1, r.id)
  }
  assert.equal((await u.create('approve_code', { code_hash: '7'.repeat(64) })).status, 'pending')
})

test('#4391 實跑：多支手機，任一支先回算數，另一支再回就找不到；list 不再列出', { skip }, async () => {
  const t = await boot({ phones: ['ph1', 'ph2'] })
  await t.db.exec(`insert into relay.device_keys(node, tenant_id, sign_pub, signed_by) values ('ph2', '${T1}', '${'C'.repeat(43)}', '${U1}')`)
  const a = await t.create('type_text', TYPE)
  assert.deepEqual(a.phones.map(p => p.node), ['ph1', 'ph2'])
  assert.equal((await t.rpc('asn_relay_web_allow_list', U1, 'ph2')).allows.length, 1)
  assert.equal((await t.decide(a.id, 'approve', 'ph2', 'C'.repeat(43))).status, 'allowed')
  assert.equal((await t.decide(a.id, 'approve', 'ph1')).error, 'not_found')
  assert.equal((await t.decide(a.id, 'deny', 'ph1')).error, 'not_found')
  assert.equal((await t.rpc('asn_relay_web_allow_list', U1, 'ph1')).allows.length, 0)
  assert.equal((await t.status(a.id)).status, 'allowed')
})

test('#4391 實跑：不是本人的手機、電腦或網頁節點、沒簽過的金鑰、別人的網頁登入，一律不能決定或發起', { skip }, async () => {
  const t = await boot({ phones: ['ph1', 'ph3'] })
  const a = await t.create('type_text', TYPE)
  for (const actor of ['pc1', 'web1', 'ph3']) assert.equal((await t.decide(a.id, 'approve', actor)).error, 'forbidden')
  assert.equal((await t.decide(a.id, 'approve', 'ph1', 'Z'.repeat(43))).error, 'forbidden')
  await t.db.exec(`update relay.device_keys set signed_by = null where node = 'ph1'`)
  assert.equal((await t.decide(a.id)).error, 'forbidden')
  assert.equal((await t.rpc('asn_relay_web_allow_list', U1, 'web1')).error, 'forbidden')
  assert.equal((await t.rpc('asn_relay_web_allow_sign_fields', U1, 'pc1', a.id)).error, 'forbidden')
  assert.equal((await t.create('type_text', TYPE, S3)).error, 'forbidden')
  assert.equal((await t.rpc('asn_relay_web_allow_status', U1, S2, a.id)).error, 'not_found')
  assert.equal((await t.rpc('asn_relay_web_allow_cancel', U1, S2, a.id)).error, 'not_found')
  assert.equal((await t.status(a.id)).status, 'pending')
})

test('#4391 實跑：簽章欄位——只回這一筆的編號類欄位與手機已簽過的公鑰', { skip }, async () => {
  const t = await boot()
  const a = await t.create('type_text', TYPE)
  const f = await t.rpc('asn_relay_web_allow_sign_fields', U1, 'ph1', a.id)
  assert.deepEqual(Object.keys(f).sort(), ['expires_ms', 'id', 'kind', 'sign_pub', 'target_hash', 'user_id', 'web_session_id'])
  assert.equal(f.sign_pub, PUB)
  assert.equal(f.web_session_id, S1)
  assert.match(f.target_hash, /^[0-9a-f]{64}$/)
  assert.equal((await t.rpc('asn_relay_web_allow_decide', U1, 'ph1', a.id, 'approve', PUB, 'short')).error, 'bad_request')
  assert.equal((await t.rpc('asn_relay_web_allow_decide', U1, 'ph1', a.id, 'maybe', PUB, SIG)).error, 'bad_request')
})

test('#4391 實跑：目標欄位只收規定的編號類欄位，多一欄、缺一欄、型別不對、含控制字元都拒絕', { skip }, async () => {
  const t = await boot()
  const bad = [
    ['type_text', { ...TYPE, note: 'x' }], ['type_text', { device: 'pc1' }], ['type_text', { device: 'pc1 x', window: 'w' }],
    ['type_text', { device: 1, window: 'w' }], ['type_text', { device: 'pc1', window: 'a\nb' }], ['type_text', 'x'], ['type_text', [1]],
    ['approve_code', { code_hash: 'not-hex' }], ['group_invite_create', { group: 'g1', recent: '5' }], ['group_invite_create', { group: 'g1', recent: 100 }],
    ['nope', TYPE], ['launch_partner', null],
  ]
  for (const [k, target] of bad) assert.equal((await t.create(k, target)).error, 'bad_request', JSON.stringify([k, target]))
  assert.equal((await t.create('group_invite_create', { group: 'g1', recent: 5 })).status, 'pending')
})

test('#4391 實跑：每個種類對到的級別', { skip }, async () => {
  const t = await boot()
  const lv = async k => (await t.db.query(`select relay.web_allow_level($1) l`, [k])).rows[0].l
  const want = { watch_screen: 'C', type_text: 'B', approve_code: 'B', launch_partner: 'B', host_confirm: 'B', group_ai_add: 'B', group_allow_others: 'B', group_invite_create: 'C', invitee_can_do: 'B' }
  for (const [k, l] of Object.entries(want)) assert.equal(await lv(k), l, k)
  assert.equal(await lv('other'), null)
  const check = (await t.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'web_allows_kind_check'`)).rows[0].d
  for (const k of Object.keys(want)) assert.ok(check.includes(`'${k}'`), k)
})

test('#4391 實跑：推播目標認得 web_allow，舊的三種行為不變', { skip }, async () => {
  const before = await boot({ upTo: '20261221540000_room_bells_web.sql' })
  const after = await boot()
  for (const b of [before, after]) {
    await b.db.exec(`insert into relay.push_tokens(node, token, updated_at) values ('ph1', '${'t'.repeat(40)}', now())`)
  }
  const pt = (b, k) => b.rpc('asn_relay_push_targets', U1, k)
  assert.equal((await pt(before, 'web_allow')).error, 'bad_request')
  const got = await pt(after, 'web_allow')
  assert.deepEqual(got.targets.map(x => x.node), ['ph1'])
  assert.deepEqual((await pt(after, 'web_allow')).targets.map(x => x.node), ['ph1'])
  for (const k of ['confirm', 'owner_mail', 'waiting', 'x']) assert.deepEqual(await pt(after, k), await pt(before, k), k)
  assert.deepEqual((await pt(after, 'owner_mail')).targets.map(x => x.node), [])
})

test('#4391 靜態：表與函式都收回一般角色的權限，只給後台', () => {
  const sql = readMigration(F)
  assert.ok(sql.includes('enable row level security'))
  const fns = [...sql.matchAll(/create or replace function public\.(asn_relay_web_allow_\w+)/g)].map(m => m[1])
  assert.equal(fns.length, 7)
  for (const f of fns) {
    assert.ok(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon, authenticated`).test(sql), f)
    assert.ok(new RegExp(`grant execute on function public\\.${f}\\([^)]*\\) to service_role`).test(sql), f)
  }
})

test('#4391 實跑：回復檔——新表與函式消失，推播目標回到只認三種', { skip }, async () => {
  const t = await boot()
  await t.db.exec(runnable(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)))
  const left = (await t.db.query(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where p.proname like '%web_allow%' and s.nspname in ('public','relay')`)).rows[0].n
  assert.equal(left, 0)
  assert.equal((await t.db.query(`select to_regclass('relay.web_allows') r`)).rows[0].r, null)
  assert.equal((await t.rpc('asn_relay_push_targets', U1, 'web_allow')).error, 'bad_request')
  assert.equal((await t.rpc('asn_relay_push_targets', U1, 'confirm')).targets.length, 0)
})
