// #2161 2d-2：視窗名單回報（roster）由後台鏡寫進回報匯流排（migration 20261130100000_report_roster_mirror.sql）。
// 靜態：交易內、有回復說明、只加不改、鏡寫的子交易寫法、回復檔與套用前逐字相同。
// 實跑（pglite，載入真實 migration 鏈）：舊表與新表的寫入、鏡寫失敗不影響名單、錯誤返回不動新表、停用中的 kind、驗證與雜湊、舊名包裝、回復、重跑。
// 跨呼叫比時間時，第二次呼叫前先把新表那一列的時間往回推（不 sleep）；時間相等與排序一律在 SQL 裡比。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

// 載入放在任何 test() 之前：登記到一半才 await 的話，單支跑時後面的實跑測試可能被無聲略掉。
const PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const DIR = new URL('../supabase/migrations/', import.meta.url)
const MIG = '20261130100000_report_roster_mirror.sql'
const PREV = '20261128100000_roster_drop_bad_entry.sql' // 套用前有效的函式定義
const GRANTS_SRC = '20261024110000_roster_kind.sql' // 兩行授權的原文
const DOWN = new URL('../supabase/sql/rollback/20261130100000_report_roster_mirror_down.sql', import.meta.url)
const norm = s => s.replace(/\r\n/g, '\n').replace(/create extension if not exists \w+[^;]*;/g, '')
const read = f => norm(fs.readFileSync(new URL(f, DIR), 'utf8'))
const readDown = () => norm(fs.readFileSync(DOWN, 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const stripComments = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const outsideFn = sql => stripComments(sql).replace(/\$function\$[\s\S]*?\$function\$/g, 'BODY')
// 函式從 create 到結尾標記的整段原文（舊檔用大寫 CREATE OR REPLACE FUNCTION，比對不分大小寫）
const fnText = sql => sql.match(/create or replace function public\.asn_relay_roster\([\s\S]*?as \$function\$[\s\S]*?\$function\$;/i)?.[0]
const grants = sql => sql.split('\n').filter(l => /^(revoke|grant) .*public\.asn_relay_roster\(/i.test(l))
const lineRange = (f, from, to) => read(f).split('\n').slice(from - 1, to)
const DECLS = '  v_payload jsonb;\n  v_lock_timeout text;\n'
// 鏡寫段：從它的註解起，到子交易的 end; 為止（後面緊接組回傳值）
const MIRROR = /\n {2}-- #2161 2d-2[^\n]*\n {2}begin\n[\s\S]*?\n {2}exception when others then\n[\s\S]*?\n {2}end;(?=\n {2}v_out := )/

test('靜態：交易內、有回復說明與回復檔、排在上一版之後', () => {
  assert.ok(files.includes(MIG))
  assert.ok(files.indexOf(MIG) > files.indexOf('20261130000000_report_presence_mirror.sql'), '排在在線回報鏡寫之後')
  assert.ok(files.indexOf(MIG) > files.indexOf(PREV), '排在上一版函式之後')
  const sql = read(MIG)
  assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
  assert.match(sql, /^-- 回復：supabase\/sql\/rollback\/20261130100000_report_roster_mirror_down\.sql/m)
  assert.ok(fs.existsSync(DOWN), 'down 檔存在')
})

test('靜態（只加不改）：拿掉兩行宣告與鏡寫段後等於上一版；函式外只有登記與授權', () => {
  const sql = read(MIG)
  const prevLines = lineRange(PREV, 17, 105)
  assert.match(prevLines[0], /^CREATE OR REPLACE FUNCTION public\.asn_relay_roster\(/, '前提：行號範圍從函式開頭起')
  assert.equal(prevLines.at(-1), '$function$;', '前提：行號範圍到函式結尾')
  const fn = fnText(sql)
  assert.ok(fn.includes(DECLS), '兩個不給初值的變數')
  const seg = fn.match(MIRROR)
  assert.ok(seg, '找得到鏡寫段，且後面緊接組回傳值')
  assert.ok(fn.slice(0, seg.index).endsWith('\n  end if;'), '鏡寫段在門鈴區塊之後')
  const stripped = fn.replace(DECLS, '').replace(MIRROR, '')
  assert.notEqual(stripped, fn, '前提：真的拿掉了東西')
  assert.equal(stripped, prevLines.join('\n'))
  const code = stripComments(sql)
  assert.deepEqual([...code.matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]), ['public.asn_relay_roster'])
  const outside = outsideFn(sql)
  assert.doesNotMatch(outside, /alter table|create table|drop |delete from|truncate|update relay/i)
  assert.deepEqual([...outside.matchAll(/insert into ([\w.]+)/gi)].map(m => m[1]), ['relay.report_kinds'])
  assert.match(outside, /on conflict \(kind\) do nothing;/)
  const want = lineRange(GRANTS_SRC, 82, 83)
  assert.match(want[0], /^revoke all on function public\.asn_relay_roster\(/, '前提：抓到 revoke 那一行')
  assert.match(want[1], /^grant execute on function public\.asn_relay_roster\(/, '前提：抓到 grant 那一行')
  assert.deepEqual(grants(sql), want, '授權與原文逐字相同')
  assert.doesNotMatch(code, /grant [^;]*to (anon|authenticated|public)/i)
})

test('靜態：鏡寫的順序在子交易裡、有設 lock_timeout 並設回原值、警告格式、不依賴 relay.reports 的型別', () => {
  const body = stripComments(fnText(read(MIG)))
  assert.match(body, /SECURITY DEFINER\s+SET search_path TO ''/)
  assert.doesNotMatch(body, /%rowtype|%type\b/i)
  const declare = body.slice(body.indexOf('declare'), body.indexOf('\nbegin'))
  assert.match(declare, /^\s*v_payload jsonb;$/m, 'payload 不在 declare 給初值')
  assert.match(declare, /^\s*v_lock_timeout text;$/m, 'lock_timeout 原值不在 declare 給初值')
  const sub = body.match(/\n {2}begin\n[\s\S]*?\n {2}exception when others then\n[\s\S]*?\n {2}end;/)?.[0]
  assert.ok(sub, '找得到鏡寫的子交易')
  const order = [
    'v_lock_timeout := current_setting(\'lock_timeout\');',
    'set_config(\'lock_timeout\', \'1s\', true)',
    'jsonb_build_object(\'agents\'',
    'insert into relay.reports',
    'sha256(',
    'set_config(\'lock_timeout\', v_lock_timeout, true)',
    'exception when others then',
    'raise warning',
  ].map(s => { const i = sub.indexOf(s); assert.ok(i >= 0, `子交易裡要有：${s}`); return i })
  assert.deepEqual(order, [...order].sort((a, b) => a - b), '順序：記下原值 → 設 1 秒 → 組內容 → 算雜湊寫入 → 設回 → 接錯誤')
  assert.equal(body.split('relay.reports').length - 1, 1, 'relay.reports 只在子交易裡寫一次')
  assert.match(sub, /into v_payload from relay\.roster r where r\.node = p_node;/, '內容取自寫完後的舊表')
  assert.match(sub, /payload = case when r\.hash = excluded\.hash then r\.payload else excluded\.payload end/)
  assert.match(sub, /changed_at = case when r\.hash = excluded\.hash then r\.changed_at else excluded\.changed_at end/)
  assert.match(sub, /raise warning 'roster 鏡寫失敗 node=% sqlstate=%', p_node, sqlstate;/, '警告只帶節點代號與 sqlstate')
  assert.doesNotMatch(body, /sqlerrm|stacked diagnostics/i)
  assert.doesNotMatch(body, /asn_relay_report\(|report_rate|pg_notify|realtime/, '不經回報寫入函式、不計頻率、不敲匯流排門鈴')
})

test('靜態：回復檔的函式與授權和套用前逐字相同，只刪 roster 的資料列與登記列', () => {
  const down = readDown(), prev = read(PREV)
  assert.match(fnText(prev) ?? '', /^CREATE OR REPLACE FUNCTION/, '前提：抓得到上一版（大寫）函式')
  assert.equal(fnText(down), fnText(prev))
  assert.deepEqual(grants(down), lineRange(GRANTS_SRC, 82, 83))
  assert.match(down, /^begin;$/m); assert.match(down, /^commit;$/m)
  assert.match(down, /^-- +select node from relay\.reports where kind = 'roster';$/m, '檔頭寫套完再查一次晚到的列')
  assert.deepEqual(outsideFn(down).split('\n').filter(l => /^(delete|drop|alter|truncate|update|insert|create)/i.test(l) && !/^create or replace function/i.test(l)),
    ["delete from relay.reports where kind = 'roster';", "delete from relay.report_kinds where kind = 'roster';"])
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
// 手機最近上線過：電腦的名單有變時，回傳的 bell_topics 會帶到它
const SEED = `
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at) values
      ('${PC}', '工作機', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows', now()),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android', now());`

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
// 回傳值以文字取回，比「逐字相同」用
const rosterText = async (db, agents, { node = PC, fn = 'asn_relay_roster', options } = {}) =>
  (await db.query(`select public.${fn}($1, $2::jsonb)::text r`, [node, agents === null ? null : JSON.stringify(agents)], options)).rows[0].r
const roster = async (db, agents, opts) => JSON.parse(await rosterText(db, agents, opts))
const mirror = async (db, node = PC) => (await q(db, `select * from relay.reports where node = $1 and kind = 'roster'`, [node]))[0]
const mirrorNames = async (db, node = PC) => (await mirror(db, node)).payload.agents.map(a => a.name)
const mirrorCount = async db => (await q(db, `select count(*)::int c from relay.reports where kind = 'roster'`))[0].c
const oldRows = (db, node = PC) => q(db, `select name, status, cwd_label, engine, detail, context_pct, mod_loaded, kind, receivable, model, hidden, elevated
  from relay.roster where node = $1 order by name`, [node])
// 整列轉成文字（時間保留到微秒），比「完全沒動」用
const wholeOld = async (db, node = PC) => (await q(db, `select coalesce(jsonb_agg(to_jsonb(r) order by r.name), '[]'::jsonb)::text t from relay.roster r where node = $1`, [node]))[0].t
const whole = async (db, node = PC) => (await q(db, `select to_jsonb(r)::text t from relay.reports r where node = $1 and kind = 'roster'`, [node]))[0]?.t
const times = async (db, node = PC) => (await q(db, `select payload::text p, updated_at::text u, changed_at::text c, written_at::text w from relay.reports where node = $1 and kind = 'roster'`, [node]))[0]
// 這次呼叫和上一次（before）比：內容與 changed_at 有沒有變、兩個時間有沒有前進
const compare = async (db, before, node = PC) => (await q(db, `select payload::text = $2 as payload_same, changed_at = $3::timestamptz as changed_same, changed_at > $3::timestamptz as changed_moved,
  updated_at > $4::timestamptz as updated_moved, written_at > $5::timestamptz as written_moved from relay.reports where node = $1 and kind = 'roster'`, [node, before.p, before.c, before.u, before.w]))[0]
// 把新表那一列的時間往回推 secs 秒
const age = (db, secs = 100, node = PC) => db.query(`update relay.reports set written_at = written_at - make_interval(secs => $2), updated_at = updated_at - make_interval(secs => $2),
  changed_at = changed_at - make_interval(secs => $2) where node = $1 and kind = 'roster'`, [node, secs])
const enable = db => db.exec(`update relay.report_kinds set enabled = true where kind = 'roster'`)
const validate = async db => (await q(db, `select relay.report_validate('roster', payload) r from relay.reports where node = $1 and kind = 'roster'`, [PC]))[0].r
// 錯誤訊息原文就是整份回報內容：警告要是帶了原文，一定抓得到
const boom = db => db.exec(`create function public.mirror_boom() returns trigger language plpgsql as $$ begin raise exception '%', new.payload::text; end $$;
  create trigger mirror_boom before insert or update on relay.reports for each row execute function public.mirror_boom();`)

const FULL = {
  name: 'A-全欄位', status: 'busy', cwd_label: 'asn', engine: 'claude', detail: '正在改程式', context_pct: 42,
  mod_loaded: false, kind: 'service', receivable: false, model: 'sonnet', hidden: false, elevated: true,
}

test('上報兩筆：舊表照舊；新表一列、依名字排序、只有規格的欄位、時間和舊表相等、不計入頻率', { skip }, async () => {
  const db = await boot()
  assert.equal(await mirrorCount(db), 0, '不回填：下一次回報前沒有列')
  const sent = [{ name: 'B-只給名字' }, { ...FULL, active_at: Date.now(), launcher: '不收', avatar: '不收', platform: '不收' }]
  assert.deepEqual(await roster(db, sent), { count: 2, changed: true, bell_topics: ['bell-ph'] })
  const none = { status: null, cwd_label: null, engine: null, detail: null, context_pct: null, mod_loaded: null, model: null, hidden: null, elevated: null }
  assert.deepEqual(await oldRows(db), [FULL, { ...none, name: 'B-只給名字', kind: 'window', receivable: true }])
  assert.equal(await mirrorCount(db), 1)
  const { payload } = await mirror(db)
  assert.deepEqual(Object.keys(payload), ['agents'])
  assert.equal(payload.agents.length, 2)
  assert.deepEqual(payload.agents[0], FULL)
  assert.deepEqual(payload.agents[1], { name: 'B-只給名字', kind: 'window', receivable: true })
  assert.equal((await q(db, `select (select jsonb_agg(x.e->>'name' order by x.i) from jsonb_array_elements(r.payload->'agents') with ordinality x(e, i))
      = (select jsonb_agg(o.name order by o.name) from relay.roster o where o.node = r.node) as ok from relay.reports r where r.node = $1 and r.kind = 'roster'`, [PC]))[0].ok, true)
  assert.deepEqual((await q(db, `select count(*)::int n, bool_and(o.seen_at = r.updated_at) u, bool_and(r.written_at = r.updated_at) w, bool_and(r.changed_at = r.updated_at) c
      from relay.roster o join relay.reports r on r.node = o.node and r.kind = 'roster' where o.node = $1`, [PC]))[0], { n: 2, u: true, w: true, c: true })
  assert.equal((await q(db, 'select count(*)::int c from relay.report_rate'))[0].c, 0)
})

test('整批取代；相同名單再送 changed_at 與 payload 不變、updated_at 前進；改任一欄 changed_at 前進', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: 'A', status: 'busy' }, { name: 'B' }, { name: 'C' }])
  assert.deepEqual(await mirrorNames(db), ['A', 'B', 'C'])
  await age(db)
  const list = [{ name: 'A', status: 'idle' }, { name: 'B', context_pct: 10 }]
  await roster(db, list)
  assert.deepEqual((await mirror(db)).payload, { agents: [
    { name: 'A', status: 'idle', kind: 'window', receivable: true },
    { name: 'B', context_pct: 10, kind: 'window', receivable: true },
  ] })
  await age(db)
  const aged = await times(db)
  await roster(db, list)
  assert.deepEqual(await compare(db, aged), { payload_same: true, changed_same: true, changed_moved: false, updated_moved: true, written_moved: true })
  // 使用量百分比不影響舊路徑回傳的 changed，但內容變了，新表的 changed_at 要前進
  await age(db)
  const aged2 = await times(db)
  assert.equal((await roster(db, [list[0], { name: 'B', context_pct: 11 }])).changed, false, '前提：舊路徑認為沒變')
  assert.deepEqual(await compare(db, aged2), { payload_same: false, changed_same: false, changed_moved: true, updated_moved: true, written_moved: true })
  assert.equal((await mirror(db)).payload.agents[1].context_pct, 11)
  assert.equal((await q(db, `select changed_at = updated_at as c from relay.reports where node = $1 and kind = 'roster'`, [PC]))[0].c, true)
  assert.equal(await mirrorCount(db), 1, '一台一列')
})

test('空陣列：舊表清空、新表是空名單（不是 null）', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: 'A' }])
  assert.deepEqual(await mirrorNames(db), ['A'], '前提：清空前有內容')
  assert.equal((await roster(db, [])).count, 0)
  assert.deepEqual(await oldRows(db), [])
  assert.deepEqual((await mirror(db)).payload, { agents: [] })
  // 沒有舊列、也沒有新列時直接送空陣列：一樣留一列空名單
  await roster(db, [], { node: PH })
  assert.deepEqual((await mirror(db, PH)).payload, { agents: [] })
})

test('整批不合規兩表都不動；部分不合規新表只含收下的；同名兩筆取最後那筆', { skip }, async () => {
  const db = await boot()
  const bad = [{ name: 'x'.repeat(61) }, 'str', { name: '' }]
  assert.equal((await roster(db, bad)).count, 0)
  assert.equal(await mirrorCount(db), 0, '沒有列時整批不合規也不寫')
  await roster(db, [{ name: 'A' }, { name: 'B' }])
  await age(db)
  const old = await wholeOld(db), now = await whole(db)
  assert.ok(now, '前提：新表有列')
  assert.deepEqual(await roster(db, bad), { count: 0, changed: false, bell_topics: [], dropped: ['x'.repeat(61), '', ''] })
  assert.equal(await wholeOld(db), old)
  assert.equal(await whole(db), now)
  const partial = await roster(db, [{ name: 'C' }, { name: 'D', status: 's'.repeat(21) }])
  assert.deepEqual(partial.dropped, ['D'])
  assert.deepEqual(await mirrorNames(db), ['C'])
  await roster(db, [{ name: 'E', status: 'first' }, { name: 'E', status: 'last' }])
  assert.deepEqual((await mirror(db)).payload, { agents: [{ name: 'E', status: 'last', kind: 'window', receivable: true }] })
})

test('錯誤返回（沒權限、不是陣列、超過 100 筆）不動新表', { skip }, async () => {
  const db = await boot()
  await roster(db, [{ name: 'A' }])
  await age(db)
  const before = await whole(db)
  assert.ok(before, '前提：新表有列')
  for (const agents of [null, { name: 'A' }, 'str', Array.from({ length: 101 }, (_, i) => ({ name: `n${i}` }))]) {
    assert.deepEqual(await roster(db, agents), { error: 'bad_request' })
    assert.equal(await whole(db), before)
  }
  assert.deepEqual(await roster(db, [{ name: 'A' }], { node: 'nope00' }), { error: 'forbidden' })
  for (const change of [`can_roster = false, can_invite = false`, `can_roster = true, status = 'left'`]) {
    await db.query(`update relay.nodes set ${change} where id = $1`, [PC])
    for (const agents of [[{ name: 'B' }], []]) {
      assert.deepEqual(await roster(db, agents), { error: 'forbidden' }, change)
      assert.equal(await whole(db), before)
    }
  }
  assert.equal(await mirrorCount(db), 1)
})

test('鏡寫丟例外：舊表照寫、回傳值逐字相同、清空照樣成立；警告只帶節點代號與 sqlstate', { skip }, async () => {
  const WIN = '視窗甲不可外流', FOLDER = '資料夾不可外流', DETAIL = '說明不可外流'
  const agents = [{ name: WIN, status: 'busy', cwd_label: FOLDER, detail: DETAIL }, { name: 'x'.repeat(61) }]
  const clean = await boot(), broken = await boot()
  await boom(broken)
  const call = async (db, list) => {
    const notices = []
    const text = await rosterText(db, list, { options: { onNotice: n => notices.push(n) } })
    return { text, notices }
  }
  const good = await call(clean, agents)
  const first = await call(broken, agents)
  const parsed = JSON.parse(good.text)
  assert.deepEqual(parsed.bell_topics, ['bell-ph'], '前提：門鈴清單非空')
  assert.equal(parsed.dropped.length, 1, '前提：有一筆被丟掉')
  assert.equal(first.text, good.text)
  assert.deepEqual(await oldRows(broken), await oldRows(clean))
  assert.equal((await oldRows(broken))[0].name, WIN, '舊表照寫')
  assert.equal(await mirrorCount(clean), 1)
  assert.equal(await mirrorCount(broken), 0, '前提：鏡寫真的失敗了')
  // 已經有新列時掛上 trigger 再清空：舊表清空、新表那一列原封不動
  await age(clean) // 掛上之前先往回推，否則這句更新也會觸發
  await boom(clean)
  const before = await whole(clean)
  const empty = await call(clean, [])
  const cleared = JSON.parse(empty.text)
  assert.deepEqual([cleared.count, cleared.changed, 'error' in cleared], [0, true, false], '清空回成功')
  assert.deepEqual(await oldRows(clean), [], '清空照樣成立')
  assert.equal(await whole(clean), before)
  // 先確認兩次都收到警告，再確認警告裡沒有名單內容
  for (const [label, got] of [['上報', first], ['清空', empty]]) {
    const w = got.notices.filter(n => n.severity === 'WARNING')
    assert.equal(w.length, 1, `${label}：收到一則警告`)
    assert.ok(w[0].message.includes(PC), `${label}：含節點代號`)
    assert.ok(w[0].message.includes('P0001'), `${label}：含 sqlstate`)
  }
  for (const n of [...first.notices, ...empty.notices]) {
    const all = Object.getOwnPropertyNames(n).map(k => String(n[k])).join('\n')
    assert.ok(all.includes(n.message), '前提：整則警告的欄位都攤開來比')
    for (const s of [WIN, FOLDER, DETAIL]) assert.ok(!all.includes(s), `不含 ${s}`)
  }
})

test('回報表不在時呼叫仍成功、舊表照寫', { skip }, async () => {
  const db = await boot()
  await db.exec('drop table relay.reports')
  const notices = []
  const r = await roster(db, [{ name: 'A' }], { options: { onNotice: n => notices.push(n) } })
  assert.equal(r.count, 1)
  assert.deepEqual((await oldRows(db)).map(x => x.name), ['A'])
  assert.ok(notices.some(n => n.severity === 'WARNING' && n.message.includes('42P01')), '前提：鏡寫真的因為表不在而失敗')
})

test('停用中：asn_relay_report 回 disabled、asn_relay_report_get 回 unknown_kind，鏡寫不受影響', { skip }, async () => {
  const db = await boot(upToMig)
  await roster(db, [{ name: 'A' }])
  assert.equal(await mirrorCount(db), 1, '停用不影響鏡寫')
  await age(db)
  const before = await whole(db)
  const w = (await q(db, `select public.asn_relay_report($1, 'roster', '{"agents":[]}'::jsonb) r`, [PC]))[0].r
  assert.deepEqual(w, { ok: false, rejected_reason: 'disabled' })
  assert.equal(await whole(db), before)
  const g = (await q(db, `select public.asn_relay_report_get($1, 'roster', array[$1]::text[]) r`, [PC]))[0].r
  assert.deepEqual(g, { ok: false, rejected_reason: 'unknown_kind' })
})

test('打開後：鏡寫產生的空名單、全欄位、像 email 與金鑰的字串都通過 report_validate', { skip }, async () => {
  const db = await boot()
  await roster(db, [])
  assert.equal(await validate(db), 'disabled', '前提：打開前是停用')
  await enable(db)
  assert.deepEqual((await mirror(db)).payload, { agents: [] })
  assert.equal(await validate(db), null, '空名單')

  await roster(db, [FULL, { name: 'B' }])
  assert.deepEqual((await mirror(db)).payload.agents[0], FULL, '前提：12 欄全滿')
  assert.equal(await validate(db), null, '全欄位')

  const mail = 'a@b.co', long = 'Ab3'.repeat(11), sk = 'sk-abcdefgh'
  assert.equal(long.length, 33)
  const agents = [
    { name: `1 ${mail}`, status: mail, cwd_label: mail, detail: mail, model: mail },
    { name: `${long}2`, cwd_label: long, detail: long, model: long },
    { name: `${sk}3`, status: sk, cwd_label: sk, engine: sk, detail: sk, kind: sk, model: sk },
  ]
  await roster(db, agents)
  const stored = (await mirror(db)).payload.agents
  assert.equal(stored.length, 3)
  for (const a of agents) {
    const got = stored.find(x => x.name === a.name)
    for (const [k, v] of Object.entries(a)) assert.equal(got[k], v, `前提：${k} 原樣寫進新表`)
  }
  assert.equal(await validate(db), null, '像 email 與金鑰的字串')
  // 前提：每個放行欄位的測試資料真的會被檢查擋到（把那一欄從放行清單拿掉就不通過）
  for (const [list, fields, why] of [
    ['allow_email', ['name', 'status', 'cwd_label', 'detail', 'model'], 'looks_like_email'],
    ['allow_secret', ['name', 'status', 'cwd_label', 'engine', 'detail', 'kind', 'model'], 'looks_like_secret'],
  ]) {
    for (const f of fields) {
      const r = (await q(db, `select relay.report_check_spec(jsonb_set(k.spec, array[$2::text], (k.spec -> $2::text) - $3::text), r.payload) r
        from relay.report_kinds k join relay.reports r on r.kind = k.kind where k.kind = 'roster' and r.node = $1`, [PC, list, f]))[0].r
      assert.equal(r, why, `${list} 拿掉 ${f}`)
    }
  }
})

test('打開後：100 筆滿載（中文與控制字元）仍在大小上限內、通過 report_validate', { skip }, async () => {
  const db = await boot()
  await enable(db)
  const ctrl = '\u0001' // 轉成 JSON 文字佔 6 位元組，且不是有短寫法的 \b \t \n \f \r
  const fill = (head, n) => head + ctrl.repeat(n - head.length)
  const agents = Array.from({ length: 100 }, (_, i) => ({
    name: fill(String.fromCodePoint(0x4E00 + i), 60), status: fill('中', 20), cwd_label: fill('中', 80), engine: 'e'.repeat(20), detail: fill('中', 80),
    context_pct: 100, mod_loaded: false, kind: 'k'.repeat(20), receivable: false, model: fill('中', 60), hidden: false, elevated: true,
  }))
  assert.equal((await roster(db, agents)).count, 100)
  const size = (await q(db, `select jsonb_array_length(payload -> 'agents') n, octet_length(payload::text) bytes, size from relay.reports where node = $1 and kind = 'roster'`, [PC]))[0]
  assert.equal(size.n, 100)
  assert.ok(size.bytes >= 200000, `前提：真的接近滿載（${size.bytes}）`)
  assert.equal(size.size, size.bytes)
  assert.deepEqual((await mirror(db)).payload.agents.find(a => a.name === agents[0].name), agents[0], '前提：每一欄都沒有被截掉或丟掉')
  assert.equal(await validate(db), null)
})

test('hash／size 和 asn_relay_report 同一套算法', { skip }, async () => {
  const db = await boot()
  await enable(db)
  await roster(db, [{ name: '甲', status: 'idle', detail: '多位元組說明' }])
  const sizeOk = async () => (await q(db, `select size = octet_length(payload::text) and size >= char_length(payload::text) as ok from relay.reports where node = $1 and kind = 'roster'`, [PC]))[0].ok
  assert.equal(await sizeOk(), true)
  await age(db)
  const same = { agents: [{ name: '甲', status: 'idle', detail: '多位元組說明', kind: 'window', receivable: true }] }
  const r = (await q(db, `select public.asn_relay_report($1, 'roster', $2::jsonb) r`, [PC, JSON.stringify(same)]))[0].r
  assert.deepEqual(r, { ok: true, changed: false })
  await roster(db, [])
  assert.equal(await sizeOk(), true)
})

test('舊名包裝 irori_relay_roster 呼叫後新表同樣有列', { skip }, async () => {
  const db = await boot()
  assert.equal((await roster(db, [{ name: '舊名' }], { fn: 'irori_relay_roster' })).count, 1)
  assert.deepEqual(await mirrorNames(db), ['舊名'])
})

test('回復：套 down 後函式、授權、簽章數回到套用前；只清掉 roster；down 後可再套 up', { skip }, async () => {
  const db = await boot(beforeMig)
  const fn = () => q(db, `select pg_get_functiondef(oid) def, prosrc, proacl::text acl, pg_get_function_identity_arguments(oid) args,
      has_function_privilege('anon', oid, 'execute') anon, has_function_privilege('authenticated', oid, 'execute') auth, has_function_privilege('service_role', oid, 'execute') svc
    from pg_proc where proname = 'asn_relay_roster' order by 4`)
  const count = async () => (await q(db, `select count(*)::int c from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('relay', 'public')`))[0].c
  const kinds = async () => (await q(db, 'select kind from relay.report_kinds order by kind')).map(x => x.kind)
  const data = async () => (await q(db, 'select kind from relay.reports order by kind')).map(x => x.kind)
  const before = await fn(), beforeCount = await count()
  assert.equal(before.length, 1)
  await db.exec(read(MIG))
  assert.notEqual((await fn())[0].prosrc, before[0].prosrc, '前提：up 真的換了函式')
  await roster(db, [{ name: 'A' }])
  assert.deepEqual((await q(db, `select public.asn_relay_report($1, 'echo', '{"text":"留著"}'::jsonb) r`, [PC]))[0].r, { ok: true, changed: true })
  assert.deepEqual((await q(db, `select public.asn_relay_asn_presence_set($1, 'ASN', '0.2.40', 'online', null) r`, [PC]))[0].r, { ok: true })
  assert.deepEqual(await data(), ['echo', 'presence', 'roster'], '前提：down 前三種資料列都在')
  assert.deepEqual(await kinds(), ['echo', 'presence', 'roster'])
  await db.exec(readDown())
  assert.deepEqual(await fn(), before)
  assert.equal(await count(), beforeCount)
  assert.deepEqual(await data(), ['echo', 'presence'])
  assert.deepEqual(await kinds(), ['echo', 'presence'])
  assert.equal((await roster(db, [{ name: 'B' }])).count, 1)
  assert.deepEqual((await oldRows(db)).map(x => x.name), ['B'])
  assert.equal(await mirrorCount(db), 0, '回復後不再鏡寫')
  await db.exec(read(MIG))
  await roster(db, [{ name: 'C' }])
  assert.deepEqual(await mirrorNames(db), ['C'], 'up 再套一次：鏡寫回來')
  assert.deepEqual(await kinds(), ['echo', 'presence', 'roster'])
})

test('migration 重跑一次不出錯，已改過的 enabled 與已有的列不受影響', { skip }, async () => {
  const db = await boot(upToMig)
  await roster(db, [{ name: 'A' }])
  await enable(db)
  const before = await whole(db)
  await db.exec(read(MIG))
  assert.equal(await whole(db), before)
  assert.equal((await q(db, `select enabled from relay.report_kinds where kind = 'roster'`))[0].enabled, true, '登記列已存在就不覆蓋')
  assert.equal((await roster(db, [{ name: 'B' }])).count, 1)
})

test('還原驗證：拿掉 exception 段後，鏡寫失敗會讓整支呼叫丟錯', { skip }, async () => {
  const sql = read(MIG)
  const broken = sql.replace(/\n {2}exception when others then\n(?: {4}--[^\n]*\n)* {4}raise warning [^\n]*;/, '')
  assert.notEqual(broken, sql, '前提：替換真的發生')
  assert.doesNotMatch(stripComments(broken), /exception when others|raise warning/)
  const db = await boot(beforeMig)
  await db.exec(broken)
  await boom(db)
  await assert.rejects(roster(db, [{ name: 'A' }]), /agents/)
  assert.deepEqual(await oldRows(db), [], '沒有子交易保護時，名單寫入跟著整支回復')
})

test('登記列整列如規格', { skip }, async () => {
  const db = await boot(upToMig)
  const k = (await q(db, `select * from relay.report_kinds where kind = 'roster'`))[0]
  const s = max => ({ type: 'string', max })
  const b = { type: 'bool' }
  assert.deepEqual(k, {
    kind: 'roster', mode: 'snapshot', validator: null, max_bytes: 262144, keepalive_seconds: 30, min_interval_seconds: 5, read_scope: 'self', enabled: false,
    spec: {
      fields: {
        agents: {
          type: 'array', max: 100,
          of: {
            type: 'object',
            fields: {
              name: s(60), status: s(20), cwd_label: s(80), engine: s(20), detail: s(80), context_pct: { type: 'int', min: 0, max: 100 },
              mod_loaded: b, kind: s(20), receivable: b, model: s(60), hidden: b, elevated: b,
            },
            required: ['name'],
          },
        },
      },
      required: ['agents'],
      allow_email: ['name', 'status', 'cwd_label', 'detail', 'model'],
      allow_secret: ['name', 'status', 'cwd_label', 'engine', 'detail', 'kind', 'model'],
    },
  })
})

// 全部測試都登記完才掛收尾
closeAtEnd()
