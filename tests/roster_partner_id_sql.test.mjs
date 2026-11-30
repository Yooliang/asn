// 名單每一列存夥伴編號、夥伴編號同步收視窗宣告的編號（#2479 B2）：20261130500000_roster_partner_id.sql
// 靜態：回復檔的函式逐字等於上一版；權限與屬性；只加欄位。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261130500000_roster_partner_id.sql'
const DIR = new URL('../supabase/migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../sql/rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
// 本張改寫的函式 → 本張之前最後一次定義它的檔
const PREVIOUS = {
  'public.asn_relay_list': '20261123120000_online_window.sql',
  'public.asn_relay_partner_sync_core': '20261129500000_partner_sync_rename_dup_names.sql',
  'relay.mail_of_partner': '20261130300000_inbox_partner_id.sql',
  'relay.partner_resolve': '20261022000100_partner_id.sql',
}

test('靜態：回復檔改回去的四支函式逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261130500000_')).length, 1, '版本號沒撞')
  for (const [name, file] of Object.entries(PREVIOUS)) {
    const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${name}(`))
    assert.equal(defines.at(-1), file, `${name} 本張之前最後一次定義`)
    assert.equal(body(down, name), body(read(file), name), name)
  }
})

test('靜態：兩邊都在交易內；函式都是 security definer 加空 search_path；只加欄位、不刪列、不轉換資料', () => {
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m) }
  const heads = [...code(mig).matchAll(/create or replace function [\s\S]*?\bas \$function\$/gi)].map(m => m[0])
  assert.equal(heads.length, 7)
  for (const h of heads) assert.match(h, /security definer\s+set search_path (to|=) ''/i, h)
  assert.doesNotMatch(code(mig), /drop table|drop column|truncate|delete from relay\.(roster|partners|partner_names|partner_archives|messages)\b|primary key|grant [^;]*to (anon|authenticated|public)/i)
  assert.equal((code(mig).match(/alter table/gi) ?? []).length, 1)
  assert.match(code(mig), /^alter table relay\.roster add column if not exists partner_id text;$/m)
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261130500000_roster_partner_id_down\.sql/m)
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
const PC = 'wrk9b2', PH = 'phn1a1', BRIDGE = 'brg5d6', OTHER = 'qqq3c4'
const P = n => `p_${String(n).padStart(20, '0')}`
const S = n => `sess-${String(n).padStart(4, '0')}-aaaa`

async function boot(include = f => f <= F) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`)
  for (const f of files.filter(include)) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者'), ('${T2}', '${U2}', '財務員');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, can_roster) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', true),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android', true),
      ('${BRIDGE}', '舊橋', 'k3', 'bell-br', 'member', '${T1}', '${U1}', 'active', '電腦', 'linux', true),
      ('${OTHER}', '別台', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows', true);`)
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const rows = async (db, sql, args) => (await db.query(sql, args)).rows
const roster = (db, names, node = PC) => one(db, `public.asn_relay_roster($1, $2::jsonb)`, [node, JSON.stringify(names.map(name => ({ name, status: 'idle', engine: 'claude' })))])
const sync = (db, windows, node = PC) => one(db, `public.asn_relay_partner_sync($1, $2::jsonb)`, [node, JSON.stringify(windows)])
const w = (name, s, partnerId) => ({ name, ...(s ? { session_id: S(s) } : {}), ...(partnerId ? { partner_id: partnerId } : {}) })
const idOf = (r, name) => r.partners.find(p => p.name === name)?.partner_id
const list = db => one(db, `public.asn_relay_list($1::uuid)`, [T1])
const member = async (db, node = PC) => (await list(db)).find(m => m.id === node)
const listed = async (db, node = PC) => {
  const m = await member(db, node)
  return Object.fromEntries([...m.agents, ...m.offline_agents].map(a => [a.name, a.partner_id]))
}
const stored = async (db, node = PC) => Object.fromEntries((await rows(db, `select name, partner_id from relay.roster where node = $1`, [node])).map(r => [r.name, r.partner_id]))
const partner = (db, id, node, name, tenant = T1) =>
  db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name) values ($1, $2, $3, $4)`, [id, tenant, node, name])
const nameOf = async (db, id) => (await rows(db, `select current_name from relay.partners where partner_id = $1`, [id]))[0]?.current_name ?? null
const oldNames = async (db, id) => (await rows(db, `select name from relay.partner_names where partner_id = $1 order by name`, [id])).map(r => r.name)

// 隨機的夥伴編號換成出現順序、時間換成固定字，才能比兩個資料庫
const normalize = value => {
  const seen = new Map()
  return JSON.parse(JSON.stringify(value)
    .replace(/p_[0-9a-f]{20}/g, id => { if (!seen.has(id)) seen.set(id, `P${seen.size + 1}`); return seen.get(id) })
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(\+\d\d:\d\d|Z)/g, 'T'))
}

test('沒有任何視窗宣告：名單回應、同步回應、夥伴資料在套用前後相同', { skip }, async () => {
  const run = async db => {
    const out = []
    const snap = async label => out.push({
      label,
      list: await list(db),
      partners: await rows(db, `select current_name, current_session, node from relay.partners order by node, current_name nulls last, current_session`),
      old: await rows(db, `select p.current_name, n.name from relay.partner_names n join relay.partners p using (partner_id) order by 1 nulls last, 2`),
    })
    await roster(db, ['甲', '乙', '沒同步的'])
    await roster(db, ['丙'], BRIDGE)
    await snap('同步之前')
    out.push(await sync(db, [w('甲', 1), w('乙', 2)]))
    await snap('同步之後')
    await roster(db, ['甲改', '乙'])
    await snap('改名、還沒同步')
    out.push(await sync(db, [w('甲改', 1), w('乙', 2)]))
    await snap('改名、同步後')
    await roster(db, ['甲改', '乙'])
    out.push(await sync(db, [w('乙', 1), w('甲改', 2)]))
    await snap('互換名字')
    out.push(await sync(db, [w('甲改', 3), w('甲改', 4), w('丁', 5), { released: true, session_id: S(1) }]))
    await snap('同名跳過與讓出現名')
    await roster(db, ['甲', '丁'])
    await snap('舊名的新列')
    return normalize(out)
  }
  const before = await run(await boot(f => f < F))
  const after = await run(await boot())
  assert.ok(before.some(x => x.label === '同步之後' && x.list.some(m => m.agents.some(a => a.partner_id === 'P1'))), '比對的內容真的有夥伴編號')
  assert.deepEqual(after, before)
})

test('名單列存夥伴編號：同步後寫上、重新回報保留、改名跟著走；沒有夥伴資料的列是空的', { skip }, async () => {
  const db = await boot()
  await roster(db, ['甲', '乙'])
  assert.deepEqual(await stored(db), { 甲: null, 乙: null })
  const r = await sync(db, [w('甲', 1)])
  const A = idOf(r, '甲')
  assert.deepEqual(await stored(db), { 甲: A, 乙: null })
  await roster(db, ['甲', '乙'])
  assert.deepEqual(await stored(db), { 甲: A, 乙: null })
  assert.deepEqual(await listed(db), { 甲: A, 乙: null })
  await roster(db, ['甲改', '乙'])
  assert.deepEqual(await stored(db), { 甲改: null, 乙: null })
  await sync(db, [w('甲改', 1)])
  assert.deepEqual(await stored(db), { 甲改: A, 乙: null })
})

test('舊名在 7 天轉寄期內，名單列不會因此拿到改名那位的編號', { skip }, async () => {
  const db = await boot()
  await partner(db, P(1), PC, '甲')
  await db.query(`update relay.partners set current_name = '甲改' where partner_id = $1`, [P(1)])
  await db.query(`insert into relay.partner_names(partner_id, name) values ($1, '甲')`, [P(1)])
  await roster(db, ['甲', '甲改'])
  assert.deepEqual(await stored(db), { 甲: null, 甲改: P(1) })
  assert.deepEqual(await listed(db), { 甲: null, 甲改: P(1) })
  assert.equal(await one(db, `relay.partner_resolve($1, '甲')`, [PC]), P(1), '寄信用的解析照舊看舊名')
  assert.equal(await one(db, `relay.partner_resolve($1, '甲', true)`, [PC]), null)
})

test('名單回應以存下來的值為準；沒存值的舊列照目前名字現查；別台或不存在的編號當作沒有', { skip }, async () => {
  const db = await boot()
  await partner(db, P(1), PC, '甲')
  await partner(db, P(2), PC, '乙')
  await partner(db, P(3), OTHER, '丙', T2)
  await db.query(`update relay.partners set last_active_at = now(), avatar = 'data:image/png;base64,QUJD', avatar_updated_at = now() where partner_id = $1`, [P(2)])
  await db.query(`insert into relay.partner_archives(tenant_id, key, node, name, was_offline, archived_by) values ($1, $2, $3, '乙', false, $3)`, [T1, P(2), PC])
  await roster(db, ['甲', '乙'])
  const set = (name, id) => db.query(`update relay.roster set partner_id = $3 where node = $1 and name = $2`, [PC, name, id])
  await set('甲', null)
  assert.deepEqual(await listed(db), { 甲: P(1), 乙: P(2) }, '舊列沒有值：現查')
  await set('甲', P(2))
  const a = (await member(db)).agents.find(x => x.name === '甲')
  assert.equal(a.partner_id, P(2), '以存下來的值為準')
  assert.ok(a.last_active_at && a.avatar_updated_at && a.archived, '最後活動、頭像、封存跟著同一個編號')
  for (const bad of [P(3), P(99)]) {
    await set('甲', bad)
    const x = (await member(db)).agents.find(y => y.name === '甲')
    assert.deepEqual([x.partner_id, x.last_active_at, x.avatar_updated_at, x.archived], [null, null, null, false], bad)
  }
})

test('指定接班與刪除夥伴之後，名單列跟著更新', { skip }, async () => {
  const db = await boot()
  await partner(db, P(1), PC, '前任')
  await roster(db, ['新窗'])
  const r = await sync(db, [w('新窗', 1)])
  const fresh = idOf(r, '新窗')
  assert.deepEqual(await stored(db), { 新窗: fresh })
  const ok = await one(db, `public.asn_relay_partner_succeed($1::uuid, $2, $3, $4, $5)`, [U1, PC, P(1), PC, '新窗'])
  assert.deepEqual(ok, { ok: true, partner_id: P(1) })
  assert.deepEqual(await stored(db), { 新窗: P(1) })
  // 接班後舊版用戶端照舊同步：還是前任的編號；仍宣告被併掉的編號：不認，結果一樣
  assert.equal(idOf(await sync(db, [w('新窗', 1)]), '新窗'), P(1))
  assert.equal(idOf(await sync(db, [w('新窗', 1, fresh)]), '新窗'), P(1))
  await db.query(`delete from relay.partners where partner_id = $1`, [P(1)])
  assert.deepEqual(await stored(db), { 新窗: null })
})

test('宣告認得：名字與 session 都換了仍是同一位；舊名記下、session 記交接、名單列寫上', { skip }, async () => {
  const db = await boot()
  const A = idOf(await sync(db, [w('甲', 1)]), '甲')
  await roster(db, ['乙'])
  const r = await sync(db, [w('乙', 2, A)])
  assert.deepEqual(r, { partners: [{ name: '乙', partner_id: A }] })
  assert.equal(await nameOf(db, A), '乙')
  assert.deepEqual(await oldNames(db, A), ['甲'])
  assert.deepEqual(await rows(db, `select session_id, ended_at is null as open from relay.partner_sessions where partner_id = $1 order by session_id`, [A]),
    [{ session_id: S(1), open: false }, { session_id: S(2), open: true }])
  assert.deepEqual(await stored(db), { 乙: A })
  // 沒帶 session 的視窗也能宣告
  assert.equal(idOf(await sync(db, [w('丙', null, A)]), '丙'), A)
})

test('宣告認得的夥伴，不會被同一批沒宣告的視窗用 session 或名字拿走（順序顛倒也一樣）', { skip }, async () => {
  for (const reverse of [false, true]) {
    const db = await boot()
    const A = idOf(await sync(db, [w('甲', 1)]), '甲')
    // 沒宣告的那個：名字是甲原本的名字、session 是甲用過的
    const batch = [w('甲', 1), w('乙', 2, A)]
    const r = await sync(db, reverse ? [...batch].reverse() : batch)
    assert.equal(idOf(r, '乙'), A)
    const other = idOf(r, '甲')
    assert.ok(other && other !== A, `另一個視窗是新夥伴（reverse=${reverse}）`)
    assert.equal(await nameOf(db, A), '乙')
    assert.equal(await nameOf(db, other), '甲')
  }
})

test('宣告互換名字：各自維持原編號', { skip }, async () => {
  const db = await boot()
  const r0 = await sync(db, [w('甲'), w('乙')])
  const [A, B] = [idOf(r0, '甲'), idOf(r0, '乙')]
  const r = await sync(db, [w('乙', null, A), w('甲', null, B)])
  assert.deepEqual([idOf(r, '乙'), idOf(r, '甲')], [A, B])
  assert.deepEqual([await nameOf(db, A), await nameOf(db, B)], ['乙', '甲'])
})

test('宣告不認（別台、同租戶別台、不存在、格式錯、型別錯、同一批重複）：結果與沒帶宣告相同，整批照收', { skip }, async () => {
  const setup = async db => {
    await partner(db, P(1), PC, '甲')
    await partner(db, P(3), OTHER, '別', T2)
    await partner(db, P(4), PH, '手')
  }
  const run = async windows => {
    const db = await boot()
    await setup(db)
    const r = await sync(db, windows)
    return normalize({ r, p: await rows(db, `select partner_id, node, current_name from relay.partners order by node, current_name nulls last`) })
  }
  const plain = await run([w('乙', 2), w('丙', 3)])
  for (const [label, a, b] of [
    ['別帳號的', P(3), undefined], ['同帳號別台的', P(4), undefined], ['不存在', P(99), undefined],
    ['格式錯', 'p_xyz', undefined], ['型別錯', 7, undefined], ['暫時代號', 't_00000000000000000001', undefined],
    ['同一批重複', P(1), P(1)],
  ]) {
    const got = await run([{ ...w('乙', 2), partner_id: a }, { ...w('丙', 3), ...(b ? { partner_id: b } : {}) }])
    assert.deepEqual(got, plain, label)
  }
})

test('宣告它的視窗因同名或同一段對話重複被跳過：宣告不算，別的視窗照原規則', { skip }, async () => {
  const db = await boot()
  const A = idOf(await sync(db, [w('甲', 1)]), '甲')
  const r = await sync(db, [w('重', 2, A), w('重', 3), w('甲', 1)])
  assert.deepEqual(r.partners, [{ name: '甲', partner_id: A }])
  const r2 = await sync(db, [w('乙', 4, A), w('丙', 4), w('甲', 1)])
  assert.deepEqual(r2.partners, [{ name: '甲', partner_id: A }])
})

test('用夥伴編號收信：改名後寄到舊名，7 天內收得到（並轉到新名字），超過 7 天收不到', { skip }, async () => {
  for (const [age, got] of [['6 days 23 hours', true], ['7 days 1 minute', false], ['8 days', false]]) {
    const db = await boot()
    await roster(db, ['舊名'])
    const A = idOf(await sync(db, [w('舊名', 1)]), '舊名')
    await roster(db, ['新名'])
    await sync(db, [w('新名', 1)])
    await db.query(`update relay.partner_names set renamed_at = now() - $2::interval where partner_id = $1`, [A, age])
    const sent = await one(db, `public.asn_relay_send($1, 'sender', $2, '舊名', '改名後寄的', null)`, [PH, PC])
    assert.ok(sent.id, `${age} 寄得出去`)
    const inbox = await one(db, `public.asn_relay_inbox_agent($1, null, $2)`, [PC, A])
    assert.deepEqual(inbox.map(m => m.id), got ? [sent.id] : [], age)
    const [m] = await rows(db, `select to_agent, to_partner_id, forwarded_from from relay.messages where id = $1`, [sent.id])
    assert.deepEqual(m, got ? { to_agent: '新名', to_partner_id: A, forwarded_from: '舊名' } : { to_agent: '舊名', to_partner_id: null, forwarded_from: null }, age)
    assert.equal(await one(db, `public.asn_relay_ack_agent($1, null, array[$2]::uuid[], $3)`, [PC, sent.id, A]), got ? 1 : 0, age)
  }
})

test('mail_of_partner：各種空值組合的結果與套用前相同；空值時不查名字', { skip }, async () => {
  const values = {
    node: [PC, null], agent: ['甲', '沒這位', '', null], to: [P(1), P(2), null], id: [P(1), P(2), '', null],
  }
  const run = async db => {
    await partner(db, P(1), PC, '甲')
    const out = []
    for (const n of values.node) for (const a of values.agent) for (const t of values.to) for (const i of values.id) {
      out.push([n, a, t, i, await one(db, `relay.mail_of_partner($1, $2, $3, $4)`, [n, a, t, i])])
    }
    return out
  }
  const before = await run(await boot(f => f < F))
  const db = await boot()
  assert.deepEqual(await run(db), before)
  // 把名字解析換成一呼叫就丟錯：空值組合照樣回 false，有值的才會碰到它
  await db.exec(`create or replace function relay.partner_resolve(p_node text, p_name text, p_current_only boolean default false)
    returns text language plpgsql as $$ begin raise exception 'resolve called'; end $$;`)
  for (const [a, i] of [[null, P(1)], ['', P(1)], ['甲', null]]) {
    assert.equal(await one(db, `relay.mail_of_partner($1, $2, null, $3)`, [PC, a, i]), false)
  }
  await assert.rejects(one(db, `relay.mail_of_partner($1, '甲', null, $2)`, [PC, P(1)]), /resolve called/)
})

test('權限與簽章：每支只有一個簽章；對外函式只給 service_role，新函式不開放', { skip }, async () => {
  const db = await boot()
  const can = async (role, sig) => (await rows(db, `select has_function_privilege($1, $2, 'EXECUTE') p`, [role, sig]))[0].p
  for (const name of ['partner_resolve', 'mail_of_partner', 'asn_relay_list', 'asn_relay_partner_sync_core', 'roster_fill_partner', 'roster_refresh_partners', 'partners_refresh_roster']) {
    assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname = $1`, [name]))[0].c, 1, name)
  }
  for (const role of ['anon', 'authenticated']) {
    for (const sig of ['public.asn_relay_list(uuid, boolean)', 'public.asn_relay_partner_sync_core(text, jsonb)', 'relay.partner_resolve(text, text, boolean)',
      'relay.mail_of_partner(text, text, text, text)', 'relay.roster_fill_partner()', 'relay.roster_refresh_partners(text)', 'relay.partners_refresh_roster()']) {
      assert.equal(await can(role, sig), false, `${role} ${sig}`)
    }
  }
  assert.equal(await can('service_role', 'public.asn_relay_list(uuid, boolean)'), true)
  assert.equal(await can('service_role', 'relay.partner_resolve(text, text, boolean)'), true)
})

test('回復檔實跑：欄位與新函式拿掉、舊行為照常；可再套回；migration 重跑不出錯', { skip }, async () => {
  const db = await boot()
  await roster(db, ['甲'])
  const A = idOf(await sync(db, [w('甲', 1)]), '甲')
  await db.exec(down)
  assert.equal((await rows(db, `select count(*)::int c from information_schema.columns where table_schema = 'relay' and table_name = 'roster' and column_name = 'partner_id'`))[0].c, 0)
  assert.equal((await rows(db, `select count(*)::int c from pg_proc where proname in ('roster_fill_partner', 'roster_refresh_partners', 'partners_refresh_roster')`))[0].c, 0)
  assert.equal((await rows(db, `select pg_get_function_identity_arguments(oid) a from pg_proc where proname = 'partner_resolve'`)).length, 1)
  await roster(db, ['甲', '乙'])
  const r = await sync(db, [w('甲', 1), w('乙', 2, A)])
  assert.equal(idOf(r, '甲'), A, '回復後不認宣告')
  assert.equal((await listed(db)).甲, A)
  assert.equal((await one(db, `public.asn_relay_inbox_agent($1, null, $2)`, [PC, A])).length, 0)
  await db.exec(mig)
  await db.exec(mig)
  assert.equal((await listed(db)).甲, A)
})

closeAtEnd()
