// #2725 ② 換帳號畫面自動選的後台部分：20261207210000_other_account_auto.sql
// 靜態：交易內、新函式只給 service_role、不動表；回復檔的兩支函式本體逐字等於上一版。
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈到本張為止；「套用前」＝只套檔名小於本張的檔。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261207210000_other_account_auto.sql'
const PREV_NOTICE = '20261130740000_term_perm_notice_partner_id.sql'
const PREV_SETTINGS = '20261029120000_ai_wake_limit_200.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('$function$', s) + 10) + 11)
}
const NOTICE = 'public.asn_relay_waiting_notice'
const SETTINGS = 'public.asn_account_settings'
const FUNCS = [`${SETTINGS}(uuid, integer, boolean)`, 'public.asn_relay_account_flags(text)', `${NOTICE}(text, text, text, text, text, text)`]

test('靜態：交易內、三支函式只給 service_role、不動表與資料；回復檔本體逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261207210000_')).length, 1, '版本號沒撞')
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${NOTICE}(`)).at(-1), PREV_NOTICE)
  assert.equal(files.filter(f => f < F && read(f).includes(`create or replace function ${SETTINGS}(`)).at(-1), PREV_SETTINGS)
  for (const f of [mig, down]) {
    assert.match(f, /^begin;$/m)
    assert.match(f, /^commit;$/m)
    assert.doesNotMatch(f, /grant [^;]*to (anon|authenticated|public)/)
    assert.doesNotMatch(f, /create table|drop table|alter table|create policy|truncate|delete from/i)
  }
  for (const sig of FUNCS) {
    assert.ok(mig.includes(`revoke all on function ${sig} from public, anon, authenticated;`), sig)
    assert.ok(mig.includes(`grant execute on function ${sig} to service_role;`), sig)
  }
  assert.equal(body(down, NOTICE), body(read(PREV_NOTICE), NOTICE), '通知函式回復成上一版')
  assert.equal(body(down, SETTINGS), body(read(PREV_SETTINGS), SETTINGS), '帳號設定函式回復成上一版')
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'bbbbbbbb-0000-0000-0000-000000000002'
// PC＝本人的電腦；PH＝本人的手機（收件）；FOREIGN＝別人掛在本人租戶的；NOOWNER＝沒有主人；GONE＝停用
const PC = 'wrk9b2', PH = 'phn1a1', OTHER = 'qqq3c4', FOREIGN = 'frn3c4', NOOWNER = 'now5e6', GONE = 'gon5e5'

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
      ('${OTHER}', '別人的電腦', 'k4', 'bell-q', 'member', '${T2}', '${U2}', 'active', '電腦', 'windows'),
      ('${FOREIGN}', '外部成員', 'k5', 'bell-f', 'member', '${T1}', '${U2}', 'active', '電腦', 'windows'),
      ('${NOOWNER}', '沒有主人', 'k6', 'bell-o', 'member', '${T1}', null, 'active', '電腦', 'windows'),
      ('${GONE}', '停用的', 'k7', 'bell-g', 'member', '${T1}', '${U1}', 'disabled', '電腦', 'windows');`)
  return db
}

const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const settings = (db, user, limit = null, auto = null) => one(db, `${SETTINGS}($1, $2, $3)`, [user, limit, auto])
const flags = (db, node) => one(db, 'public.asn_relay_account_flags($1)', [node])
async function notice(db, kind, { detail = null, tool = null, node = PC, keep = false } = {}) {
  if (!keep) await db.query(`update relay.messages set created_at = now() - interval '2 hours'`)
  const res = await one(db, `${NOTICE}($1, $2, $3, $4, $5)`, [node, 'asn雯', kind, detail, tool])
  const mails = (await db.query(`select distinct kind, body from relay.messages where from_node = $1 and created_at > now() - interval '1 hour'`, [node])).rows
  return { res, mails }
}

test('帳號設定：沒設過＝開；兩項各改各的、不互相蓋；舊的兩個參數呼叫照常', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await settings(db, U1), { ai_wake_limit: 20, other_account_auto: true })
  assert.deepEqual(await settings(db, U1, null, false), { ai_wake_limit: 20, other_account_auto: false })
  assert.deepEqual(await settings(db, U1, 7), { ai_wake_limit: 7, other_account_auto: false })
  assert.deepEqual(await settings(db, U1, null, true), { ai_wake_limit: 7, other_account_auto: true })
  assert.deepEqual(await one(db, `${SETTINGS}(p_user => $1, p_ai_wake_limit => $2)`, [U1, null]), { ai_wake_limit: 7, other_account_auto: true })
  assert.deepEqual(await settings(db, U1, 201, false), { error: 'bad_request' })
  assert.deepEqual(await settings(db, U1), { ai_wake_limit: 7, other_account_auto: true }, '被拒的那次什麼都沒改')
  assert.deepEqual(await settings(db, U2), { ai_wake_limit: 20, other_account_auto: true }, '別的帳號不受影響')
})

test('節點查詢：跟著主人的開關；不是本人名下的節點一律關；停用節點 forbidden', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(await flags(db, PC), { other_account_auto: true })
  await settings(db, U1, null, false)
  assert.deepEqual(await flags(db, PC), { other_account_auto: false })
  assert.deepEqual(await flags(db, OTHER), { other_account_auto: true }, '別人的電腦看別人的開關')
  await settings(db, U1, null, true)
  for (const node of [FOREIGN, NOOWNER]) assert.deepEqual(await flags(db, node), { other_account_auto: false }, node)
  assert.deepEqual(await flags(db, GONE), { error: 'forbidden' })
  assert.deepEqual(await flags(db, 'nope00'), { error: 'forbidden' })
})

test('兩種通知：內文固定、各用自己的種類，detail 與 tool 不進內文', { skip }, async () => {
  const db = await boot()
  const args = { detail: '不該出現', tool: 'Bash' }
  const done = await notice(db, 'account_continued', args)
  assert.equal(done.res.notify, 'sent', JSON.stringify(done.res))
  assert.deepEqual(done.mails, [{ kind: 'notice:account_continued', body: '30家用：夥伴「asn雯」停在換帳號的畫面，ASN 已替你選繼續。不想自動選，到設定頁關掉。' }])
  const stuck = await notice(db, 'account_stuck', args)
  assert.equal(stuck.res.notify, 'sent', JSON.stringify(stuck.res))
  assert.deepEqual(stuck.mails, [{ kind: 'notice:account_stuck', body: '30家用：夥伴「asn雯」停在換帳號的畫面，ASN 沒有按完，請自己選。' }])
})

test('兩種通知不佔等待確認的名額', { skip }, async () => {
  const db = await boot()
  for (let i = 0; i < 6; i++) assert.equal((await notice(db, 'permission', { tool: 'Bash', keep: i > 0 })).res.notify, 'sent', `第 ${i + 1} 封`)
  assert.equal((await notice(db, 'permission', { tool: 'Bash', keep: true })).res.notify, 'rate_limited')
  assert.equal((await notice(db, 'account_stuck', { keep: true })).res.notify, 'sent')
  assert.equal((await notice(db, 'account_continued', { keep: true })).res.notify, 'sent')
})

const OLD_CALLS = [
  ['permission', { tool: 'Bash' }], ['input', { detail: 'Pick one' }], ['other', {}], ['login', {}],
  ['stuck_prompt', { detail: 'Do you want to proceed?' }], ['handoff_wait', { detail: '25', tool: '3' }],
  ['forward_stuck', { detail: 'frame', tool: '3' }], ['partner_down', { tool: '2' }],
]

test('其他種類套用前後逐字相同；兩個新種類套用前回 bad_request（拿掉本張會紅）', { skip }, async () => {
  const before = await boot(f => f < F)
  const after = await boot()
  for (const [kind, args] of OLD_CALLS) assert.deepEqual(await notice(after, kind, args), await notice(before, kind, args), kind)
  for (const kind of ['account_continued', 'account_stuck']) {
    assert.deepEqual((await notice(before, kind)).res, { error: 'bad_request' }, kind)
  }
})

test('回復檔實跑：套 down 後回到舊行為，再套回正常；權限不外流', { skip }, async () => {
  const db = await boot()
  await settings(db, U1, null, false)
  await db.exec(down)
  assert.deepEqual(await one(db, `${SETTINGS}($1)`, [U1]), { ai_wake_limit: 20 })
  assert.deepEqual((await notice(db, 'account_stuck')).res, { error: 'bad_request' })
  await assert.rejects(flags(db, PC), /does not exist/)
  await db.exec(mig)
  assert.deepEqual(await settings(db, U1), { ai_wake_limit: 20, other_account_auto: false }, '存過的值還在')
  await db.exec(mig)
  for (const sig of FUNCS) {
    for (const [role, want] of [['service_role', true], ['anon', false], ['authenticated', false]]) {
      assert.equal(await one(db, `has_function_privilege($1, '${sig}', 'EXECUTE')`, [role]), want, `${sig} ${role}`)
    }
  }
})

closeAtEnd()
