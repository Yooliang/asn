// #2161 2d-1：在線回報（presence）由後台鏡寫進回報匯流排（migration 20261130000000_report_presence_mirror.sql）。
// 靜態：交易內、有回復說明、只重寫一支函式、鏡寫的子交易寫法、回復檔與套用前逐字相同。
// 實跑（pglite，載入真實 migration 鏈）：兩張表的寫入、鏡寫失敗不影響在線、錯誤回傳不動新表、停用中的 kind、驗證與雜湊、回復、重跑。
// 跨呼叫比時間時，第二次呼叫前先把新表那一列的時間往回推（不 sleep）；時間相等與否一律在 SQL 裡比。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// 載入放在任何 test() 之前：登記到一半才 await 的話，帶 --test-force-exit 單支跑時，後面的實跑測試會被無聲略掉。
const PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const DIR = new URL('../migrations/', import.meta.url)
const MIG = '20261130000000_report_presence_mirror.sql'
const PREV = '20261112700000_presence_foreground.sql'
const DOWN = new URL('../rollback/20261130000000_report_presence_mirror_down.sql', import.meta.url)
const norm = s => s.replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const read = f => norm(fs.readFileSync(new URL(f, DIR), 'utf8'))
const readDown = () => norm(fs.readFileSync(DOWN, 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const stripComments = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
// 函式從 create 到結尾標記的整段原文
const fnText = sql => sql.match(/create or replace function public\.asn_relay_asn_presence_set\([\s\S]*?as \$function\$[\s\S]*?\$function\$;/)?.[0]
const grants = sql => sql.split('\n').filter(l => /^(revoke|grant) .*public\.asn_relay_asn_presence_set\(/.test(l))

test('靜態：交易內、有回復說明與回復檔、只做登記 kind 與重寫這一支函式、授權不變', () => {
  assert.ok(files.includes(MIG))
  assert.ok(files.indexOf(MIG) > files.indexOf('20261125100000_report_bus.sql'), '排在回報匯流排之後')
  assert.ok(files.indexOf(MIG) > files.indexOf(PREV), '排在上一版函式之後')
  const sql = read(MIG)
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  assert.match(sql, /^-- 回復：supabase\/sql\/rollback\/20261130000000_report_presence_mirror_down\.sql/m)
  assert.ok(fs.existsSync(DOWN), 'down 檔存在')
  const code = stripComments(sql)
  assert.deepEqual([...code.matchAll(/create or replace function ([\w.]+)\(/g)].map(m => m[1]), ['public.asn_relay_asn_presence_set'])
  const outside = code.replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
  assert.doesNotMatch(outside, /alter table|create table|drop |delete from|truncate|update relay|asn_relay_push_targets/i)
  assert.deepEqual([...outside.matchAll(/insert into ([\w.]+)/g)].map(m => m[1]), ['relay.report_kinds'])
  assert.match(outside, /on conflict \(kind\) do nothing;/)
  assert.deepEqual(grants(sql), grants(read(PREV)), '授權與上一版逐字相同')
  assert.equal(grants(sql).length, 2, '前提：真的抓到 revoke 與 grant')
  assert.doesNotMatch(code, /grant [^;]*to (anon|authenticated|public)/i)
})

test('靜態：鏡寫包在子交易、計算在 begin 之後、有設 lock_timeout 並設回原值、不依賴 relay.reports 的型別', () => {
  const body = stripComments(fnText(read(MIG)))
  assert.match(body, /security definer\s+set search_path to ''/)
  assert.doesNotMatch(body, /%rowtype|%type\b/i)
  const declare = body.slice(body.indexOf('declare'), body.indexOf('\nbegin'))
  assert.match(declare, /^\s*v_payload jsonb;$/m, 'payload 不在 declare 給初值')
  assert.match(declare, /^\s*v_lock_timeout text;$/m, 'lock_timeout 原值不在 declare 給初值')
  const sub = body.match(/\n {2}begin\n[\s\S]*?\n {2}exception when others then\n[\s\S]*?\n {2}end;/)?.[0]
  assert.ok(sub, '找得到鏡寫的子交易')
  const order = [
    'v_lock_timeout := current_setting(\'lock_timeout\');',
    'set_config(\'lock_timeout\', \'1s\', true)',
    'v_payload := jsonb_build_object(',
    'insert into relay.reports',
    'set_config(\'lock_timeout\', v_lock_timeout, true)',
    'exception when others then',
    'raise warning',
  ].map(s => { const i = sub.indexOf(s); assert.ok(i >= 0, `子交易裡要有：${s}`); return i })
  assert.deepEqual(order, [...order].sort((a, b) => a - b), '順序：記下原值 → 設 1 秒 → 組內容 → 寫入 → 設回 → 接錯誤')
  assert.equal(body.split('relay.reports').length - 1, 1, 'relay.reports 只在子交易裡寫一次')
  assert.match(sub, /raise warning 'presence 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;/, '警告只帶節點代號與 sqlstate')
  assert.doesNotMatch(body, /sqlerrm|stacked diagnostics/i)
  assert.doesNotMatch(body, /asn_relay_report\(|report_rate|pg_notify|realtime/, '不經回報寫入函式、不計頻率、不敲門鈴')
})

test('靜態：回復檔的函式與授權和套用前逐字相同，只刪 presence 的資料列與登記列', () => {
  const down = readDown(), prev = read(PREV)
  assert.ok(fnText(prev), '前提：抓得到上一版函式')
  assert.equal(fnText(down), fnText(prev))
  assert.deepEqual(grants(down), grants(prev))
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  const outside = stripComments(down).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
  assert.deepEqual(outside.split('\n').filter(l => /^(delete|drop|alter|truncate|update|insert|create table)/i.test(l)),
    ["delete from relay.reports where kind = 'presence';", "delete from relay.report_kinds where kind = 'presence';"])
})

const SETUP = `create role service_role; create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz default now());
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid, bucket_id text, name text); alter table storage.objects enable row level security;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create schema cron; create table cron.job(jobid serial, jobname text, schedule text, command text);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values (n,s,c) returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`
const U1 = '11111111-1111-1111-1111-111111111111'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PH = 'phn1a1'
const SEED = `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android');`

// keep：要套哪些 migration（預設全部）。講「這支套用當下的狀態」的測試只套到本支，之後的 migration 不會弄壞它。
async function boot(keep = () => true) {
  const db = track(new PGlite())
  await db.exec(SETUP)
  for (const f of files.filter(keep)) await db.exec(read(f))
  await db.exec(SEED)
  return db
}
const upToMig = f => f <= MIG
const beforeMig = f => f < MIG

const q = async (db, sql, args) => (await db.query(sql, args)).rows
// 用具名參數呼叫，和 Edge 的 db.rpc 一樣
async function setPresence(db, extra = {}, options) {
  const a = { p_node: PC, p_window: 'ASN', p_version: '0.2.40', p_status: 'online', p_psm: null, ...extra }
  const keys = Object.keys(a)
  const sql = `select public.asn_relay_asn_presence_set(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`
  return (await db.query(sql, keys.map(k => a[k]), options)).rows[0].r
}
const mirror = async (db, node = PC) => (await q(db, `select * from relay.reports where node = $1 and kind = 'presence'`, [node]))[0]
const mirrorCount = async db => (await q(db, `select count(*)::int c from relay.reports where kind = 'presence'`))[0].c
const oldRows = (db, node = PC) => q(db, 'select window_name, version, status, psm, fg_at from relay.asn_presence where node = $1 order by window_name', [node])
// 整列轉成文字（時間保留到微秒），比「完全沒動」用
const whole = async (db, node = PC) => (await q(db, `select to_jsonb(r)::text t from relay.reports r where node = $1 and kind = 'presence'`, [node]))[0]?.t
const times = async (db, node = PC) => (await q(db, `select updated_at::text u, changed_at::text c, written_at::text w from relay.reports where node = $1 and kind = 'presence'`, [node]))[0]
// 把新表那一列的時間往回推 secs 秒
const age = (db, secs = 100, node = PC) => db.query(`update relay.reports set written_at = written_at - make_interval(secs => $2), updated_at = updated_at - make_interval(secs => $2),
  changed_at = changed_at - make_interval(secs => $2) where node = $1 and kind = 'presence'`, [node, secs])
const sameClock = async (db, windowName = 'ASN', node = PC) => (await q(db, `select p.updated_at = r.updated_at as u, r.written_at = r.updated_at as w
  from relay.asn_presence p join relay.reports r on r.node = p.node and r.kind = 'presence' where p.node = $1 and p.window_name = $2`, [node, windowName]))[0]
const enable = db => db.exec(`update relay.report_kinds set enabled = true where kind = 'presence'`)

test('上線一次：舊表照舊；新表一列、欄位正確、updated_at 兩邊相等、不計入頻率', { skip }, async () => {
  const db = await boot()
  assert.equal(await mirrorCount(db), 0, '不回填：下一次回報前沒有列')
  assert.deepEqual(await setPresence(db, { p_window: '  ASN  ', p_psm: '  忙著開會  ', p_foreground: true }), { ok: true })
  const old = await oldRows(db)
  assert.equal(old.length, 1)
  assert.deepEqual([old[0].window_name, old[0].version, old[0].status, old[0].psm], ['ASN', '0.2.40', 'online', '忙著開會'])
  assert.ok(old[0].fg_at)
  assert.equal(await mirrorCount(db), 1)
  assert.deepEqual((await mirror(db)).payload, { window_name: 'ASN', version: '0.2.40', status: 'online', psm: '忙著開會', foreground: true })
  assert.deepEqual(await sameClock(db), { u: true, w: true })
  assert.equal((await q(db, `select changed_at = updated_at as c from relay.reports where node = $1 and kind = 'presence'`, [PC]))[0].c, true)
  assert.equal((await q(db, 'select count(*)::int c from relay.report_rate'))[0].c, 0)
})

test('同內容再送：changed_at 不變、updated_at 前進；改個人訊息：changed_at 前進', { skip }, async () => {
  const db = await boot()
  await setPresence(db, { p_psm: '第一句' })
  await age(db)
  const aged = await times(db)
  assert.deepEqual(await setPresence(db, { p_psm: '第一句' }), { ok: true })
  const cmp = async before => (await q(db, `select changed_at = $2::timestamptz as same, changed_at > $2::timestamptz as c, updated_at > $3::timestamptz as u, written_at > $4::timestamptz as w
    from relay.reports where node = $1 and kind = 'presence'`, [PC, before.c, before.u, before.w]))[0]
  assert.deepEqual(await cmp(aged), { same: true, c: false, u: true, w: true })
  assert.deepEqual(await sameClock(db), { u: true, w: true })
  await age(db)
  const aged2 = await times(db)
  assert.deepEqual(await setPresence(db, { p_psm: '第二句' }), { ok: true })
  assert.deepEqual(await cmp(aged2), { same: false, c: true, u: true, w: true })
  assert.equal((await mirror(db)).payload.psm, '第二句')
  assert.equal((await q(db, `select changed_at = updated_at as c from relay.reports where node = $1 and kind = 'presence'`, [PC]))[0].c, true)
  assert.equal(await mirrorCount(db), 1, '一台一列')
})

test('foreground 是 null／true／false、個人訊息空字串：鍵的有無符合規定', { skip }, async () => {
  const db = await boot()
  const base = { window_name: 'ASN', version: '0.2.40', status: 'online' }
  const cases = [
    [{ p_foreground: null }, base],
    [{ p_foreground: true }, { ...base, foreground: true }],
    [{ p_foreground: false }, { ...base, foreground: false }],
    [{ p_psm: '' }, base],
    [{ p_psm: '   ' }, base],
    [{ p_psm: '在', p_status: 'away' }, { ...base, status: 'away', psm: '在' }],
    [{ p_status: 'busy' }, { ...base, status: 'busy' }],
  ]
  for (const [args, want] of cases) {
    assert.deepEqual(await setPresence(db, args), { ok: true })
    assert.deepEqual((await mirror(db)).payload, want, JSON.stringify(args))
  }
})

test('離線：舊列保留最後版本（#3882）、新列內容恰好只有視窗名與 offline（就算帶了版本、個人訊息、前景旗標）', { skip }, async () => {
  const db = await boot()
  await setPresence(db, { p_psm: '在線中', p_foreground: true })
  assert.equal((await oldRows(db)).length, 1, '前提：有舊列')
  await age(db)
  const before = await times(db)
  assert.deepEqual(await setPresence(db, { p_status: 'offline', p_version: '0.2.40', p_psm: '掰掰', p_foreground: false }), { ok: true })
  const kept = await oldRows(db)
  assert.deepEqual(kept.map(r => [r.window_name, r.version]), [['ASN', '0.2.40']], '離線保留列、版本更新（#3882）')
  assert.deepEqual((await mirror(db)).payload, { window_name: 'ASN', status: 'offline' })
  assert.equal((await q(db, `select changed_at > $2::timestamptz and updated_at = changed_at and written_at = changed_at as ok
    from relay.reports where node = $1 and kind = 'presence'`, [PC, before.c]))[0].ok, true)
  // 沒有舊列、也沒有新列時直接離線：一樣留一列 offline
  assert.deepEqual(await setPresence(db, { p_node: PH, p_status: 'offline' }), { ok: true })
  assert.deepEqual((await mirror(db, PH)).payload, { window_name: 'ASN', status: 'offline' })
})

test('鏡寫丟例外：上線照樣寫入、離線照樣保留列（#3882）、都回 ok；警告只帶節點代號與 sqlstate', { skip }, async () => {
  const db = await boot()
  // 錯誤訊息原文就是整份回報內容：警告要是帶了原文，下面一定抓得到
  await db.exec(`create function public.mirror_boom() returns trigger language plpgsql as $$ begin raise exception '%', new.payload::text; end $$;
    create trigger mirror_boom before insert or update on relay.reports for each row execute function public.mirror_boom();`)
  const WIN = '視窗甲不可外流', PSM = '個人訊息不可外流'
  const call = async extra => {
    const notices = []
    const r = await setPresence(db, { p_window: WIN, p_psm: PSM, ...extra }, { onNotice: n => notices.push(n) })
    return { r, notices }
  }
  const online = await call({ p_foreground: true })
  assert.deepEqual(online.r, { ok: true })
  const old = await oldRows(db)
  assert.deepEqual([old.length, old[0]?.window_name, old[0]?.psm], [1, WIN, PSM], '上線照樣寫進舊表')
  const offline = await call({ p_status: 'offline' })
  assert.deepEqual(offline.r, { ok: true })
  assert.equal((await oldRows(db)).length, 1, '離線照樣保留列（#3882）')
  assert.equal(await mirrorCount(db), 0, '前提：鏡寫真的失敗了')
  // 先確認兩次都收到警告，再確認警告裡沒有回報內容
  for (const [name, got] of [['上線', online], ['離線', offline]]) {
    const w = got.notices.filter(n => n.severity === 'WARNING')
    assert.equal(w.length, 1, `${name}：收到一則警告`)
    assert.ok(w[0].message.includes(PC), `${name}：含節點代號`)
    assert.ok(w[0].message.includes('P0001'), `${name}：含 sqlstate`)
  }
  for (const n of [...online.notices, ...offline.notices]) {
    const all = Object.getOwnPropertyNames(n).map(k => String(n[k])).join('\n')
    assert.ok(all.includes(n.message), '前提：整則警告的欄位都攤開來比')
    assert.ok(!all.includes(PSM), '不含個人訊息')
    assert.ok(!all.includes(WIN), '不含視窗名')
  }
})

test('錯誤回傳不動新表：not_found、too_many、bad_request（視窗名；版本或狀態）', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await setPresence(db, { p_node: 'nope00' }), { error: 'not_found' })
  assert.equal(await mirrorCount(db), 0)
  for (let i = 0; i < 20; i++) assert.deepEqual(await setPresence(db, { p_window: `w${i}` }), { ok: true })
  await age(db)
  const before = await whole(db)
  assert.ok(before, '前提：新表有列')
  const bad = [
    [{ p_window: 'w20' }, 'too_many'],
    [{ p_window: '   ' }, 'bad_request'],
    [{ p_window: 'x'.repeat(41) }, 'bad_request'],
    [{ p_window: 'a\nb', p_status: 'offline' }, 'bad_request'],
    [{ p_window: 'w0', p_version: 'x' }, 'bad_request'],
    [{ p_window: 'w0', p_version: null }, 'bad_request'],
    [{ p_window: 'w0', p_status: 'gone' }, 'bad_request'],
    [{ p_window: 'w0', p_status: null }, 'bad_request'],
    [{ p_window: 'w0', p_psm: 'x'.repeat(81) }, 'bad_request'],
  ]
  for (const [args, error] of bad) {
    assert.deepEqual(await setPresence(db, args), { error }, JSON.stringify(args))
    assert.equal(await whole(db), before, `${JSON.stringify(args)}：新表整列不變`)
  }
  // 節點停用後回 not_found，上線與離線都不動新表
  await db.query(`update relay.nodes set status = 'left' where id = $1`, [PC])
  for (const p_status of ['online', 'offline']) {
    assert.deepEqual(await setPresence(db, { p_window: 'w0', p_status }), { error: 'not_found' })
    assert.equal(await whole(db), before)
  }
  assert.equal(await mirrorCount(db), 1)
})

test('登記列如規格；停用中：asn_relay_report 回 disabled、asn_relay_report_get 回 unknown_kind', { skip }, async () => {
  const db = await boot(upToMig)
  const k = (await q(db, `select * from relay.report_kinds where kind = 'presence'`))[0]
  assert.deepEqual(k, {
    kind: 'presence', mode: 'snapshot', validator: null, max_bytes: 1024, keepalive_seconds: 30, min_interval_seconds: 1, read_scope: 'self', enabled: false,
    spec: {
      fields: {
        window_name: { type: 'string', max: 40 }, version: { type: 'string', max: 40 }, status: { type: 'enum', values: ['online', 'away', 'busy', 'offline'] },
        psm: { type: 'string', max: 80 }, foreground: { type: 'bool' },
      },
      required: ['window_name', 'status'], allow_email: ['window_name', 'psm'], allow_secret: ['window_name', 'psm'],
    },
  })
  assert.deepEqual(await setPresence(db), { ok: true })
  assert.equal(await mirrorCount(db), 1, '停用不影響鏡寫')
  await age(db)
  const before = await whole(db)
  const w = (await q(db, `select public.asn_relay_report($1, 'presence', '{"window_name":"ASN","status":"online"}'::jsonb) r`, [PC]))[0].r
  assert.deepEqual(w, { ok: false, rejected_reason: 'disabled' })
  assert.equal(await whole(db), before)
  const g = (await q(db, `select public.asn_relay_report_get($1, 'presence', array[$1]::text[]) r`, [PC]))[0].r
  assert.deepEqual(g, { ok: false, rejected_reason: 'unknown_kind' })
})

test('打開後：鏡寫產生的每一種內容都通過 report_validate', { skip }, async () => {
  const db = await boot()
  const validate = async () => (await q(db, `select relay.report_validate('presence', payload) r from relay.reports where node = $1 and kind = 'presence'`, [PC]))[0].r
  const long32 = 'Ab3'.repeat(11)                       // 33 個連續英數
  const secretWin = `${'Z9'.repeat(16)} a@b.co`          // 32 個連續英數＋像 email
  const v33 = '1234.1234.123456-abcdefgh.1234567'
  assert.equal(secretWin.length, 39); assert.equal(v33.length, 33)
  const cases = [
    {}, { p_foreground: true }, { p_foreground: false }, { p_status: 'away' }, { p_status: 'busy' },
    { p_status: 'offline' },
    { p_psm: '字'.repeat(80), p_window: '窗'.repeat(40), p_version: v33, p_foreground: false },
    { p_psm: '\\"'.repeat(40) },
    { p_psm: `mail me a@b.co ${long32}`, p_window: secretWin },
    { p_psm: `sk-${long32}`, p_window: secretWin, p_status: 'offline' },
    { p_version: v33 },
  ]
  await setPresence(db)
  assert.equal(await validate(), 'disabled', '前提：打開前是停用')
  await enable(db)
  for (const args of cases) {
    assert.deepEqual(await setPresence(db, args), { ok: true }, JSON.stringify(args))
    const p = (await mirror(db)).payload
    assert.equal(p.window_name, args.p_window ?? 'ASN', '前提：驗的是這次寫的內容')
    assert.equal(p.status, args.p_status ?? 'online')
    if (p.status !== 'offline') { assert.equal(p.psm, args.p_psm); assert.equal(p.version, args.p_version ?? '0.2.40') }
    assert.equal(await validate(), null, JSON.stringify(args))
  }
})

test('hash／size 和 asn_relay_report 同一套算法', { skip }, async () => {
  const db = await boot()
  await enable(db)
  await setPresence(db, { p_psm: '多位元組訊息', p_foreground: false })
  assert.equal((await q(db, `select size = octet_length(payload::text) and size > char_length(payload::text) as ok from relay.reports where node = $1 and kind = 'presence'`, [PC]))[0].ok, true)
  await age(db)
  const same = { window_name: 'ASN', version: '0.2.40', status: 'online', psm: '多位元組訊息', foreground: false }
  const r = (await q(db, `select public.asn_relay_report($1, 'presence', $2::jsonb) r`, [PC, JSON.stringify(same)]))[0].r
  assert.deepEqual(r, { ok: true, changed: false })
  await setPresence(db, { p_status: 'offline' })
  assert.equal((await q(db, `select size = octet_length(payload::text) as ok from relay.reports where node = $1 and kind = 'presence'`, [PC]))[0].ok, true)
})

test('回復：套 down 後函式、授權、簽章數回到套用前；只清掉 presence；down 後可再套 up', { skip }, async () => {
  const db = await boot(beforeMig)
  const fn = () => q(db, `select pg_get_functiondef(oid) def, prosrc, proacl::text acl, pg_get_function_identity_arguments(oid) args,
      has_function_privilege('anon', oid, 'execute') anon, has_function_privilege('authenticated', oid, 'execute') auth, has_function_privilege('service_role', oid, 'execute') svc
    from pg_proc where proname = 'asn_relay_asn_presence_set' order by 4`)
  const count = async () => (await q(db, `select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('relay', 'public')`))[0].c
  const kinds = async () => (await q(db, 'select kind from relay.report_kinds order by kind')).map(x => x.kind)
  const data = async () => (await q(db, 'select kind from relay.reports order by kind')).map(x => x.kind)
  const before = await fn(), beforeCount = await count()
  assert.equal(before.length, 1)
  await db.exec(read(MIG))
  assert.notEqual((await fn())[0].prosrc, before[0].prosrc, '前提：up 真的換了函式')
  await setPresence(db)
  assert.deepEqual((await q(db, `select public.asn_relay_report($1, 'echo', '{"text":"留著"}'::jsonb) r`, [PC]))[0].r, { ok: true, changed: true })
  assert.deepEqual(await data(), ['echo', 'presence'], '前提：down 前兩種資料列都在')
  assert.deepEqual(await kinds(), ['echo', 'presence'])
  await db.exec(readDown())
  assert.deepEqual(await fn(), before)
  assert.equal(await count(), beforeCount)
  assert.deepEqual(await data(), ['echo'])
  assert.deepEqual(await kinds(), ['echo'])
  assert.deepEqual(await setPresence(db), { ok: true })
  assert.equal((await oldRows(db)).length, 1)
  assert.equal(await mirrorCount(db), 0, '回復後不再鏡寫')
  await db.exec(read(MIG))
  assert.deepEqual(await setPresence(db), { ok: true })
  assert.equal(await mirrorCount(db), 1, 'up 再套一次：鏡寫回來')
  assert.deepEqual(await kinds(), ['echo', 'presence'])
})

test('migration 重跑一次不出錯，已有的列不受影響', { skip }, async () => {
  const db = await boot(upToMig)
  await setPresence(db)
  await enable(db)
  const before = await whole(db)
  await db.exec(read(MIG))
  assert.equal(await whole(db), before)
  assert.equal((await q(db, `select enabled from relay.report_kinds where kind = 'presence'`))[0].enabled, true, '登記列已存在就不覆蓋')
  assert.deepEqual(await setPresence(db), { ok: true })
})

test('還原驗證：拿掉 exception 段後，鏡寫失敗會讓整支呼叫丟錯', { skip }, async () => {
  const sql = read(MIG)
  const broken = sql.replace(/\n {2}exception when others then\n(?: {4}--[^\n]*\n)* {4}raise warning [^\n]*;/, '')
  assert.notEqual(broken, sql, '前提：替換真的發生')
  assert.doesNotMatch(stripComments(broken), /exception when others|raise warning/)
  const db = await boot(beforeMig)
  await db.exec(broken)
  await db.exec(`create function public.mirror_boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
    create trigger mirror_boom before insert or update on relay.reports for each row execute function public.mirror_boom();`)
  await assert.rejects(setPresence(db), /boom/)
  assert.deepEqual(await oldRows(db), [], '沒有子交易保護時，在線寫入跟著整支回復')
})

// 全部測試都登記完才掛收尾
closeAtEnd()
