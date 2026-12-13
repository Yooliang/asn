import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const base = read('../migrations/20261024120000_device_code.sql')
const claim = read('../migrations/20261214020000_cloud_claim.sql')
const mig = read('../migrations/20261216030000_cloud_channels.sql')
const down = read('../rollback/20261216030000_cloud_channels_down.sql')

test('#3534 靜態：三支新函式只授權 service_role；新資料表開了 RLS、不給一般角色；回復檔拿掉函式與資料表', () => {
  for (const sig of ['asn_cloud_channels_report(text, jsonb)', 'asn_cloud_channel_list(uuid, text)',
    'asn_cloud_channel_invite(uuid, text, text, text, text, text, text)']) {
    assert.ok(mig.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function public.${sig} to service_role;`), sig)
    assert.ok(down.includes(`drop function if exists public.${sig};`), sig)
  }
  assert.doesNotMatch(mig, /grant execute[^;]*to (anon|authenticated|public)/)
  assert.ok(mig.includes('alter table relay.cloud_channels enable row level security;'))
  assert.ok(mig.includes('revoke all on table relay.cloud_channels from public, anon, authenticated;'))
  assert.ok(down.includes('drop table if exists relay.cloud_channels;'))
  assert.doesNotMatch(mig, /\b(join_code|device_code|key) text/, '資料表不得有明文欄位')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite（pglite）'

const U1 = '11111111-1111-1111-1111-111111111111'
const U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002'

async function setup() {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.tenants(id uuid primary key, owner_user uuid, id_prefix text, status text default 'active', owner_name text);
    create table relay.nodes(id text primary key, name text, key_hash text not null, bell_topic text not null, kind text, role text default 'member',
      can_invite boolean default false, machine text, status text default 'active', last_seen_at timestamptz, tenant_id uuid, owner_user uuid,
      device_id text, created_via text, created_at timestamptz default now());
    create table relay.account_events(user_id uuid, event text, node text, detail jsonb, at timestamptz default now());
    insert into relay.tenants values ('${T1}', '${U1}', 't1-', 'active', '良糕'), ('${T2}', '${U2}', null, 'active', null);
    create function relay.asn_ensure_tenant(p_user uuid, p_x text) returns relay.tenants language sql as
      $$ select * from relay.tenants where owner_user = p_user $$;
    insert into relay.nodes(id, name, key_hash, bell_topic, kind, machine, tenant_id, owner_user, created_via)
      values ('t1-cloud001', 'Claude 雲端-AB12', 'KH0', 'bell-0', 'cloud', '雲端代理', '${T1}', '${U1}', 'cloud-invite'),
             ('t1-host0001', '桌機', 'KH9', 'bell-9', 'pc', '桌機', '${T1}', '${U1}', 'login-device');`)
  await db.exec(base)
  await db.exec(claim)
  await db.exec(mig)
  return db
}
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0].r
const P = 't1-cloud001'
const CHANNELS = [{ key: 'main', name: 'Claude', self: false }, { key: 'asn-dev', name: 'asn開發', self: true }, { key: 'trip', name: '旅行' }]
const report = (db, channels = CHANNELS, node = P) => one(db, 'select public.asn_cloud_channels_report($1, $2::jsonb) r', [node, JSON.stringify(channels)])
const list = (db, user = U1, node = P) => one(db, 'select public.asn_cloud_channel_list($1, $2) r', [user, node])
let seq = 0
const invite = (db, channel = 'main', name = '小華', user = U1, node = P) => {
  seq++
  return one(db, 'select public.asn_cloud_channel_invite($1,$2,$3,$4,$5,$6,$7) r', [user, node, channel, name, 'dev-' + seq, 'spare-' + seq, 'bell-c' + seq])
}
const poll = (db, dev, keyHash = 'KHC') => one(db, 'select public.asn_device_code_poll($1,$2) r', [dev, keyHash])
const node = async (db, id) => (await db.query('select * from relay.nodes where id = $1', [id])).rows[0]
const keysOf = r => r.channels.map(c => c.key)

test('#3534 實跑：代理回報頻道清單、本人列出來，照回報順序，標出自己這個頻道', { skip }, async () => {
  const db = await setup()
  assert.deepEqual(await report(db), { ok: true, count: 3 })
  const r = await list(db)
  assert.deepEqual(r.channels, [
    { key: 'main', name: 'Claude', self: false, joined: null },
    { key: 'asn-dev', name: 'asn開發', self: true, joined: null },
    { key: 'trip', name: '旅行', self: false, joined: null },
  ])
  assert.deepEqual(await list(db, U2), { error: 'not_found' }, '別人的雲端代理看不到')
  assert.deepEqual(await list(db, U1, 't1-host0001'), { error: 'not_found' }, '一般電腦沒有頻道清單')
})

test('#3534 實跑：回報只收雲端代理自己的節點；格式不對整批不收', { skip }, async () => {
  const db = await setup()
  assert.deepEqual(await report(db, CHANNELS, 't1-host0001'), { error: 'forbidden' })
  for (const bad of [
    [{ key: 'a b', name: 'x' }],
    [{ key: 'a', name: '' }],
    [{ key: 'a', name: 'x' }, { key: 'a', name: 'y' }],
    [{ key: 'a', name: 'x', self: true }, { key: 'b', name: 'y', self: true }],
    Array.from({ length: 51 }, (_, i) => ({ key: 'k' + i, name: 'n' })),
  ]) assert.deepEqual(await report(db, bad), { error: 'bad_request' }, JSON.stringify(bad))
  assert.equal((await list(db)).channels.length, 0)
})

test('#3534 實跑：帶入頻道＝建一個等待加入的雲端節點，代理用加入碼輪詢一次拿到金鑰，清單顯示夥伴名字', { skip }, async () => {
  const db = await setup()
  await report(db)
  const a = await invite(db, 'main', ' 小華 ')
  assert.equal(a.name, '小華')
  const n = await node(db, a.id)
  assert.equal(n.kind, 'cloud'); assert.equal(n.machine, '雲端代理'); assert.equal(n.created_via, 'cloud-invite')
  assert.equal(n.owner_user, U1); assert.equal(n.tenant_id, T1); assert.match(n.key_hash, /^pending:/)
  assert.deepEqual((await list(db)).channels[0].joined, { node: a.id, name: '小華', state: 'waiting' })
  const left = await one(db, `select extract(epoch from expires_at - now())::int r from relay.device_codes where node_id = $1`, [a.id])
  assert.ok(left > 590 && left <= 600, '加入碼 10 分鐘內有效')
  const p = await poll(db, 'dev-' + seq)
  assert.equal(p.status, 'approved'); assert.equal(p.id, a.id); assert.equal(p.owner_name, '良糕')
  assert.equal((await node(db, a.id)).key_hash, 'KHC')
  assert.deepEqual((await list(db)).channels[0].joined, { node: a.id, name: '小華', state: 'joined' })
  await db.exec(`update relay.device_codes set last_poll_at = now() - interval '1 minute'`)
  assert.deepEqual(await poll(db, 'dev-' + seq, 'KHX'), { status: 'expired' }, '加入碼只能用一次')
  assert.deepEqual(await invite(db, 'main', '別的名字'), { error: 'already_joined', name: '小華' })
  const events = (await db.query(`select event, node, detail from relay.account_events where event = 'cloud_channel_invited'`)).rows
  assert.deepEqual(events, [{ event: 'cloud_channel_invited', node: a.id, detail: { parent: P } }])
})

test('#3534 實跑：自己這個頻道不能帶入；沒回報的頻道、別人的代理都不行；名字要合格', { skip }, async () => {
  const db = await setup()
  await report(db)
  assert.deepEqual(await invite(db, 'asn-dev'), { error: 'self' })
  assert.deepEqual(await invite(db, 'nope'), { error: 'not_found' })
  assert.deepEqual(await invite(db, 'main', '小華', U2), { error: 'not_found' })
  assert.deepEqual(await invite(db, 'main', '   '), { error: 'bad_request' })
  assert.deepEqual(await invite(db, 'main', 'x'.repeat(41)), { error: 'bad_request' })
  assert.deepEqual(await invite(db, 'main', 'a\u0007b'), { error: 'bad_request' })
})

test('#3537 實跑：兩個帳號用同一個頻道代號互不影響', { skip }, async () => {
  const db = await setup()
  await db.exec(`insert into relay.nodes(id, name, key_hash, bell_topic, kind, machine, tenant_id, owner_user, created_via)
    values ('n-cloud0002', '別人的雲端', 'KH2', 'bell-2', 'cloud', '雲端代理', '${T2}', '${U2}', 'cloud-invite')`)
  await report(db)
  await report(db, CHANNELS, 'n-cloud0002')
  const a = await invite(db, 'main')
  assert.ok(a.id)
  assert.equal((await list(db, U2, 'n-cloud0002')).channels.find(c => c.key === 'main').joined, null, '看不到別人的')
  assert.ok((await invite(db, 'main', '小明', U2, 'n-cloud0002')).id)
  assert.equal((await node(db, a.id)).status, 'active', '別人帶入不會作廢我的')
  assert.deepEqual(await one(db, 'select public.asn_cloud_node_revoke($1, $2) r', [U2, P]), { error: 'not_found' })
  assert.equal((await node(db, P)).status, 'active')
})

test('#3534 實跑：加入碼沒用就過期，節點作廢、頻道回到可帶入；重新帶入會作廢上一個還在等的', { skip }, async () => {
  const db = await setup()
  await report(db)
  const a = await invite(db, 'main', '小華')
  const b = await invite(db, 'main', '小華二號')
  assert.equal((await node(db, a.id)).status, 'left', '舊的等待節點作廢')
  assert.deepEqual((await list(db)).channels[0].joined, { node: b.id, name: '小華二號', state: 'waiting' })
  await db.exec(`update relay.device_codes set expires_at = now() - interval '1 second' where node_id = '${b.id}'`)
  assert.equal((await list(db)).channels[0].joined, null)
  assert.equal((await node(db, b.id)).status, 'left')
})

test('#3534 實跑：重新回報會更新名字與順序；拿掉的頻道刪掉，但已加入的頻道留著', { skip }, async () => {
  const db = await setup()
  await report(db)
  const a = await invite(db, 'main', '小華')
  await poll(db, 'dev-' + seq)
  assert.deepEqual(await report(db, [{ key: 'trip', name: '出遊' }]), { ok: true, count: 1 })
  const r = await list(db)
  assert.deepEqual(keysOf(r), ['trip', 'main'])
  assert.equal(r.channels[0].name, '出遊')
  assert.equal(r.channels[1].joined.node, a.id)
  assert.deepEqual(await report(db, [], a.id), { error: 'forbidden' }, '帶入的頻道節點不能再回報頻道')
})

test('#3534 實跑：每小時帶入上限 20 次；雲端代理沿用每帳號 10 個的上限', { skip }, async () => {
  const db = await setup()
  await report(db)
  for (let i = 0; i < 9; i++) {
    await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, kind, tenant_id, owner_user, created_via) values ($1, 'c', 'h', 'b', 'cloud', $2, $3, 'cloud-invite')`, ['c' + i, T1, U1])
  }
  assert.deepEqual(await invite(db, 'main'), { error: 'too_many' })
  await db.exec(`delete from relay.nodes where id like 'c_'`)
  await db.exec(`insert into relay.account_events(user_id, event, node) select '${U1}', 'cloud_channel_invited', 'x' from generate_series(1, 20)`)
  assert.deepEqual(await invite(db, 'main'), { error: 'rate_limited' })
})

test('#3534 實跑：回復檔套得上，等待中的頻道節點作廢、函式與資料表都拿掉', { skip }, async () => {
  const db = await setup()
  await report(db)
  const a = await invite(db, 'main', '小華')
  await db.exec(down)
  assert.equal((await node(db, a.id)).status, 'left')
  const fns = (await db.query(`select p.proname from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname like 'asn_cloud_channel%'`)).rows
  assert.deepEqual(fns, [])
  assert.equal((await db.query(`select to_regclass('relay.cloud_channels') r`)).rows[0].r, null)
})

test('#3537 實跑：帶入失敗不作廢上一個還在等的加入碼（檢查都過了才作廢）；回復檔可以連跑兩次', { skip }, async () => {
  const stillWaiting = async (db, a, dev) => {
    assert.equal((await node(db, a.id)).status, 'active', '舊的等待節點還在')
    assert.equal((await db.query(`select status from relay.device_codes where node_id = $1`, [a.id])).rows[0].status, 'approved', '舊的加入碼還有效')
    assert.deepEqual((await list(db)).channels[0].joined, { node: a.id, name: '小華', state: 'waiting' })
    assert.ok(dev)
  }
  const fail = async (label, setupFn, want, args) => {
    const db = await setup()
    await report(db)
    const a = await invite(db, 'main', '小華')
    const dev = 'dev-' + seq
    await setupFn(db, dev)
    const r = args ? await one(db, 'select public.asn_cloud_channel_invite($1,$2,$3,$4,$5,$6,$7) r', args(dev)) : await invite(db, 'main', '小華二號')
    assert.deepEqual(r, { error: want }, label)
    await stillWaiting(db, a, dev)
    const got = await poll(db, dev)
    assert.ok(got && !got.error, `${label}：舊加入碼照樣能用 ${JSON.stringify(got)}`)
  }
  await fail('名額滿', async db => {
    for (let i = 0; i < 9; i++) await db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, kind, tenant_id, owner_user, created_via) values ($1, 'c', 'h', 'b', 'cloud', $2, $3, 'cloud-invite')`, ['c' + i, T1, U1])
  }, 'too_many')
  await fail('帳號停用', db => db.exec(`update relay.tenants set status = 'suspended' where id = '${T1}'`), 'tenant_inactive')
  await fail('每小時上限', db => db.exec(`insert into relay.account_events(user_id, event, node) select '${U1}', 'cloud_channel_invited', 'x' from generate_series(1, 20)`), 'rate_limited')
  await fail('設備碼碰撞', async () => {}, 'collision', dev => [U1, P, 'main', '小華二號', dev, 'spare-x', 'bell-x'])
  const db = await setup()
  await report(db)
  await invite(db, 'main', '小華')
  await db.exec(down)
  await db.exec(down)
  assert.equal((await db.query(`select to_regclass('relay.cloud_channels') r`)).rows[0].r, null)
})

test('#3537 靜態：帶入函式是 security definer、search_path 清空；作廢舊節點在所有檢查之後', () => {
  const body = mig.slice(mig.indexOf('create or replace function public.asn_cloud_channel_invite('), mig.indexOf('revoke all on function public.asn_cloud_channel_invite('))
  assert.match(body, /\n security definer\n set search_path to ''\n/)
  for (const sig of ['asn_cloud_channels_report', 'asn_cloud_channel_list']) {
    const f = mig.slice(mig.indexOf(`create or replace function public.${sig}(`))
    assert.match(f.slice(0, f.indexOf('$function$;') + 12), /security definer[\s\S]*set search_path to ''/i, sig)
  }
  const voidAt = body.indexOf("update relay.nodes set status = 'left'")
  for (const check of ["'bad_request'", "'not_found'", "'self'", "'already_joined'", "'rate_limited'", "'tenant_inactive'", "'too_many'", "'collision'", "'internal'"]) {
    assert.ok(body.lastIndexOf(check) < voidAt, `${check} 的檢查要在作廢舊節點之前`)
  }
  assert.match(down, /to_regclass\('relay\.cloud_channels'\) is not null/)
})

test('#3537 實跑：撤銷雲端代理時，它發出、還沒用的加入碼一併作廢、等待中的節點清掉；已加入的頻道照原規定不連帶撤銷', { skip }, async () => {
  const db = await setup()
  await report(db)
  const joined = await invite(db, 'trip', '小旅')
  const joinedDev = 'dev-' + seq
  assert.ok(!(await poll(db, joinedDev)).error, '前提：這個頻道已經拿到金鑰加入了')
  const waiting = await invite(db, 'main', '小華')
  const waitingDev = 'dev-' + seq
  assert.deepEqual(await one(db, 'select public.asn_cloud_node_revoke($1, $2) r', [U1, P]), { ok: true })
  assert.equal((await node(db, waiting.id)).status, 'left', '等待中的節點清掉')
  const late = await poll(db, waitingDev, 'KHLATE')
  assert.equal(late.status, 'expired', `撤銷後拿舊碼加入要失敗：${JSON.stringify(late)}`)
  assert.equal((await node(db, joined.id)).status, 'active', '已加入的頻道不連帶撤銷（#3534 原規定）')
  assert.equal((await db.query(`select joined_node from relay.cloud_channels where channel_key = 'main'`)).rows[0].joined_node, null)
  assert.deepEqual(await one(db, 'select public.asn_cloud_node_revoke($1, $2) r', [U2, P]), { error: 'not_found' }, '別人撤銷不了')
})

test('#3537 靜態：帶入兩個上限檢查之前先取同一個帳號的交易鎖；回復檔把撤銷函式還原', () => {
  const body = mig.slice(mig.indexOf('create or replace function public.asn_cloud_channel_invite('), mig.indexOf('revoke all on function public.asn_cloud_channel_invite('))
  const lock = body.indexOf("perform pg_advisory_xact_lock(hashtext('cloud_channel_invite:' || p_user::text));")
  assert.ok(lock > 0)
  for (const limit of ["'rate_limited'", "'too_many'"]) assert.ok(lock < body.indexOf(limit), `${limit} 的檢查要在取鎖之後`)
  assert.match(down, /create or replace function public\.asn_cloud_node_revoke/)
  assert.doesNotMatch(down.slice(down.indexOf('asn_cloud_node_revoke')), /cloud_channels/, '還原的撤銷函式不再碰頻道表')
})
