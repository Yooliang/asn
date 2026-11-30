// 夥伴不在了、ASN 判斷不出是不是它自己結束的通知（#2578 P4）：20261130200000_waiting_notice_partner_down.sql
//   asn_relay_waiting_notice 多收 p_kind = 'partner_down'；p_window＝其中一位夥伴的名字、p_tool＝這次的夥伴人數、p_detail 不使用。
// 靜態：簽章、security definer、search_path 空、權限與上一版相同；回復檔本體逐字等於上一版（20261125420000）。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈（含真的寄信與限流函式），套到本張為止；「套用前」＝只套檔名小於本張的檔。
//   內文逐字、人數的邊界、名額與等待確認同一桶、不該寄的情況、其他子類別在套用前後逐字相同、回復檔可套可回。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261130200000_waiting_notice_partner_down.sql'
const PREV = '20261125420000_waiting_notice_handoff_wait.sql'
const DIR = new URL('../supabase/migrations/', import.meta.url)
const rd = s => s.replace(/\r+\n/g, '\n')
const read = f => rd(fs.readFileSync(new URL(f, DIR), 'utf8'))
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../sql/rollback/${F.replace('.sql', '_down.sql')}`)
const prev = read(PREV)
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const FN = 'public.asn_relay_waiting_notice'
const SIG = 'text, text, text, text, text'

test('靜態：簽章、security definer、search_path、權限與上一版相同；回復檔本體逐字＝上一版；不動表、不給匿名權限', () => {
  assert.equal(files.filter(f => f.startsWith('20261130200000_')).length, 1, '版本號沒撞')
  const defines = files.filter(f => f < F && read(f).toLowerCase().includes(`create or replace function ${FN}(`))
  assert.equal(defines.at(-1), PREV, '本張之前最後一次定義這支函式的就是回復檔要換回的那一版')
  assert.match(mig, /^-- 回復：supabase\/sql\/rollback\/20261130200000_waiting_notice_partner_down_down\.sql$/m)
  assert.doesNotMatch(mig, /drop function|create table|drop table|alter table|create policy|truncate|drop /i)
  assert.doesNotMatch(mig, /grant [^;]*to (anon|authenticated|public)/)
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m)
    assert.ok(f.includes(`revoke all on function ${FN}(${SIG}) from public, anon, authenticated;`))
    assert.ok(f.includes(`grant execute on function ${FN}(${SIG}) to service_role;`))
  }
  const head = sql => body(sql, FN).slice(0, body(sql, FN).indexOf('$function$'))
  assert.equal(head(mig), head(prev), '簽章、回傳型別、security definer、search_path 與上一版逐字相同')
  assert.match(head(mig), /security definer/i)
  assert.match(head(mig), /set search_path to ''/i)
  assert.match(body(mig, FN), /'partner_down'/)
  assert.equal(body(down, FN), body(prev, FN), '回復檔本體＝上一版')
  assert.notEqual(body(mig, FN), body(prev, FN))
  assert.doesNotMatch(body(down, FN), /partner_down/)
})

let PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
// PC＝本人的電腦；PH＝本人的手機（收件）；NONAME＝沒有名字；FOREIGN、NOOWNER＝不屬於本人；GONE＝停用
const PC = 'wrk9b2', PH = 'phn1a1', NONAME = 'nul7q8', OTHER = 'qqq3c4', FOREIGN = 'frn3c4', NOOWNER = 'now5e6', GONE = 'gon5e5'

// 套用 repo 的 migration 整鏈；include 決定套到哪些檔（預設到本張為止，之後的 migration 不套）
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
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform) values
      ('${PC}', '30家用', 'k1', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${PH}', '手機', 'k2', 'bell-ph', 'member', '${T1}', '${U1}', 'active', '手機', 'android'),
      ('${NONAME}', '  ', 'k3', 'bell-n', 'member', '${T1}', '${U1}', 'active', '電腦', 'windows'),
      ('${OTHER}', '別人的電腦', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows'),
      ('${FOREIGN}', '外部成員', 'k5', 'bell-f', 'member', '${T1}', '${U2}', 'active', '電腦', 'windows'),
      ('${NOOWNER}', '沒有主人', 'k6', 'bell-o', 'member', '${T1}', null, 'active', '電腦', 'windows'),
      ('${GONE}', '停用的', 'k7', 'bell-g', 'member', '${T1}', '${U1}', 'disabled', '電腦', 'windows');`)
  return db
}

// 呼叫一次，回 { res: 函式回傳, mails: 這個節點在限流時間窗內寄出的通知（分送給多台的同一封算一筆） }。
// 預設先把先前寄的信挪出時間窗：名額重新計、讀到的只有這次寄的；keep＝true 不挪（用來累積名額）
async function call(db, kind, { detail = null, tool = null, window = 'win', node = PC, keep = false } = {}) {
  if (!keep) await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = (await db.query('select public.asn_relay_waiting_notice($1, $2, $3, $4, $5) r', [node, window, kind, detail, tool])).rows[0].r
  const mails = (await db.query(`select distinct kind, body from relay.messages where from_node = $1 and created_at > now() - interval '1 hour'`, [node])).rows
  return { res, mails }
}
// 斷言真的寄出了一封，回那一封
function sent(r, label = '') {
  assert.equal(r.res.ok, true, `${label} ${JSON.stringify(r.res)}`)
  assert.equal(r.res.notify, 'sent', `${label} ${JSON.stringify(r.res)}`)
  assert.equal(r.mails.length, 1, `${label} 寄出一封`)
  assert.ok(r.mails[0].body, `${label} 內文非空`)
  return r.mails[0]
}
const ONE = (name = 'win', device = '30家用') => `${device}：夥伴「${name}」不在了，ASN 判斷不出是不是它自己結束。寄給它的信先留著；要接回請叫醒它。`
const MANY = (n, name = 'win', device = '30家用') => `${device}：夥伴「${name}」等 ${n} 位不在了，ASN 判斷不出是不是它們自己結束。寄給它們的信先留著；要接回請叫醒它們。`

test('partner_down：一位與多位的內文逐字；通知種類是 waiting；沒有名字的設備用共用的後備寫法', { skip }, async () => {
  const db = await boot()
  const one = sent(await call(db, 'partner_down', { tool: '1', window: 'asn雯' }), '一位')
  assert.equal(one.kind, 'notice:waiting')
  assert.equal(one.body, ONE('asn雯'))
  assert.equal(one.body, '30家用：夥伴「asn雯」不在了，ASN 判斷不出是不是它自己結束。寄給它的信先留著；要接回請叫醒它。')
  const many = sent(await call(db, 'partner_down', { tool: '3', window: 'asn雯' }), '多位')
  assert.equal(many.kind, 'notice:waiting')
  assert.equal(many.body, MANY(3, 'asn雯'))
  assert.equal(many.body, '30家用：夥伴「asn雯」等 3 位不在了，ASN 判斷不出是不是它們自己結束。寄給它們的信先留著；要接回請叫醒它們。')
  assert.equal(sent(await call(db, 'partner_down', { node: NONAME }), '沒有名字').body, ONE('win', '電腦（L7Q8）'))
})

test('partner_down：人數缺、不合格式或不大於 1 用一位那一句；2 起用多位那一句，前導 0 去掉', { skip }, async () => {
  const db = await boot()
  for (const [tool, want] of [
    [null, ONE()], ['', ONE()], ['abc', ONE()], ['0', ONE()], ['1', ONE()],
    ['2', MANY(2)], ['002', MANY(2)], ['007', MANY(7)], ['1234', ONE()],
  ]) {
    assert.equal(sent(await call(db, 'partner_down', { tool }), `tool=${JSON.stringify(tool)}`).body, want, `tool=${JSON.stringify(tool)}`)
  }
})

test('partner_down：p_detail 不進內文；名字清掉控制字元、超過 60 字截斷；名字空白回 bad_request、不寄信', { skip }, async () => {
  const db = await boot()
  const detail = '這段文字不該出現\n第二行'
  assert.equal(sent(await call(db, 'partner_down', { detail }), '一位').body, ONE())
  assert.equal(sent(await call(db, 'partner_down', { detail, tool: '2' }), '多位').body, MANY(2))
  assert.equal(sent(await call(db, 'partner_down', { window: ' asn\t雯\n\x1b\x7f\x01 ' }), '控制字元').body, ONE('asn雯'))
  assert.equal(sent(await call(db, 'partner_down', { window: '甲'.repeat(59) + '乙丙丁' }), '長名字').body, ONE('甲'.repeat(59) + '乙'))
  for (const window of ['', '  ', '\t\n', null]) {
    const r = await call(db, 'partner_down', { window, tool: '2' })
    assert.deepEqual(r.res, { error: 'bad_request' }, `window=${JSON.stringify(window)}`)
    assert.equal(r.mails.length, 0)
  }
})

test('partner_down 和等待確認同一桶：寄滿 6 封後第 7 封是 rate_limited、不多寄', { skip }, async () => {
  const db = await boot()
  for (let i = 0; i < 6; i++) {
    const r = await call(db, 'permission', { tool: 'Bash', keep: i > 0 })
    assert.equal(r.res.notify, 'sent', `第 ${i + 1} 封`)
  }
  const count = async () => (await db.query(`select count(*)::int c from relay.messages where from_node = $1 and kind = 'notice:waiting'`, [PC])).rows[0].c
  const full = await count()
  assert.ok(full >= 6, '前 6 封真的寫進去了')
  const r = await call(db, 'partner_down', { tool: '2', keep: true })
  assert.equal(r.res.ok, true)
  assert.equal(r.res.notify, 'rate_limited')
  assert.equal(await count(), full, '沒有多寄')
})

test('partner_down：節點不屬於本人回 skipped、不寄信；停用節點回 forbidden', { skip }, async () => {
  const db = await boot()
  for (const node of [FOREIGN, NOOWNER]) {
    const r = await call(db, 'partner_down', { node, tool: '2' })
    assert.equal(r.res.ok, true, node)
    assert.equal(r.res.notify, 'skipped', node)
    assert.equal(r.mails.length, 0, node)
  }
  const gone = await call(db, 'partner_down', { node: GONE, tool: '2' })
  assert.deepEqual(gone.res, { error: 'forbidden' })
  assert.equal(gone.mails.length, 0)
})

const OLD_CALLS = [
  ['permission', { tool: 'Bash' }], ['permission', {}],
  ['input', { detail: 'Pick one\tof these\n1. a' }], ['input', {}],
  ['other', {}], ['other', { detail: '25', tool: '3' }],
  ['login', {}],
  ['stuck_prompt', { detail: 'Do you want to proceed?\n1. Yes', tool: 'Bash' }], ['stuck_prompt', {}],
  ['handoff_wait', { detail: '25', tool: '3' }], ['handoff_wait', {}],
  ['forward_stuck', { detail: 'frame', tool: '3' }],
  ['forward_stuck_manual', { detail: 'head_mismatch', tool: '4' }],
]

test('其他子類別在套用前、套用後逐字相同；partner_down 套用前回 bad_request、套用後寄出（拿掉本張會紅）', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot()
  for (const [kind, args] of OLD_CALLS) {
    const label = `${kind} ${JSON.stringify(args)}`
    const x = await call(before, kind, args)
    const y = await call(after, kind, args)
    sent(x, `套用前 ${label}`)
    sent(y, `套用後 ${label}`)
    assert.deepEqual(y, x, label)
  }
  const old = await call(before, 'partner_down', { tool: '2' })
  assert.deepEqual(old.res, { error: 'bad_request' })
  assert.equal(old.mails.length, 0)
  assert.equal(sent(await call(after, 'partner_down', { tool: '2' }), '套用後').body, MANY(2))
  for (const kind of ['bogus', 'partner', 'partner_down_x', '', null]) {
    const r = await call(after, kind, { tool: '2' })
    assert.deepEqual(r.res, { error: 'bad_request' }, `kind=${kind}`)
    assert.equal(r.mails.length, 0)
  }
})

test('回復檔實跑：套 down 後 partner_down 回 bad_request、其他照寄；可再套回；migration 重跑不出錯、權限不變', { skip }, async () => {
  const db = await boot()
  assert.equal(sent(await call(db, 'partner_down'), '套 down 前').body, ONE())
  await db.exec(down)
  const r = await call(db, 'partner_down')
  assert.deepEqual(r.res, { error: 'bad_request' })
  assert.equal(r.mails.length, 0)
  sent(await call(db, 'handoff_wait', { detail: '25', tool: '3' }), '套 down 後的舊種類')
  await db.exec(mig)
  assert.equal(sent(await call(db, 'partner_down'), '再套回').body, ONE())
  await db.exec(mig)
  assert.equal(sent(await call(db, 'partner_down', { tool: '2' }), '重跑後').body, MANY(2))
  for (const [role, want] of [['service_role', true], ['anon', false], ['authenticated', false]]) {
    const p = (await db.query(`select has_function_privilege($1, '${FN}(${SIG})', 'EXECUTE') p`, [role])).rows[0].p
    assert.equal(p, want, role)
  }
})

closeAtEnd()
