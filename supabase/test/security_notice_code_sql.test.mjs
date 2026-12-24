import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261225120000_security_notice_code.sql'
const DIR = new URL('../migrations/', import.meta.url)
const read = f => fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r+\n/g, '\n')
const files = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const mig = read(F), down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const zh = JSON.parse(fs.readFileSync(new URL('../../shared/i18n/zh-Hant.json', import.meta.url), 'utf8'))
const en = JSON.parse(fs.readFileSync(new URL('../../shared/i18n/en.json', import.meta.url), 'utf8'))
const render = (text, params) => text.replace(/\{(\w+)\}/g, (_, k) => { assert.ok(k in params, `少了參數 ${k}`); return String(params[k]) })
const body = (sql, name) => sql.match(new RegExp(`create or replace function ${name.replace('.', '\\.')}\\s*\\([\\s\\S]*?\\$function\\$;`))[0].split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const FNS = [
  ['public.asn_relay_term_view_notice', '20261206120000_term_view_notice_end_by_term.sql'],
  ['public.asn_relay_device_key_alert', '20261216050000_device_key_signed.sql'],
  ['public.asn_relay_device_key_publish_signed', '20261216100000_device_key_notice_auto_accept.sql'],
  ['public.asn_relay_node_mismatch_notice', '20261124100000_unnamed_device_label.sql'],
  ['relay.new_device_check', '20261214600000_new_device_first_connect.sql'],
]
const CODES = ['device_key.changed', 'device_key.first_signed', 'device_key.first_unsigned', 'device_key.reissued', 'new_device.computer', 'new_device.computer_replace', 'new_device.phone_replace',
  'node_mismatch.other', 'node_mismatch.unknown', 'view.control', 'view.watch'].map(c => `notice.${c}`)

test('#6506 靜態：五支函式只在寄出那一句後面多了代碼與參數；回復檔換回上一版', () => {
  for (const [name, prev] of FNS) {
    const old = body(read(prev), name).split('\n'), now = body(mig, name).split('\n')
    assert.equal(body(down, name), old.join('\n'), `${name} 回復`)
    const at = old.findIndex((l, i) => l !== now[i]), extra = now.length - old.length
    assert.ok(at > 0, name)
    assert.deepEqual(now.slice(at + 1 + extra), old.slice(at + 1), `${name} 後面照舊`)
    assert.ok(now[at].startsWith(old[at].replace(/\);$/, ',')), `${name} 原本的參數照舊：${now[at]}`)
  }
})

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const U1 = '11111111-1111-1111-1111-111111111111', T1 = 'aaaaaaaa-0000-0000-0000-000000000001'
const PC = 'wrk9b2', PH = 'phn1a1', LAP = 'lap3c4'

async function boot() {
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
  for (const f of files) await db.exec(read(f).replace(/create extension if not exists \w+[^;]*;/g, ''))
  await db.exec(`
    insert into auth.users(id, email) values ('${U1}', 'a@x.y');
    insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '擁有者');`)
  for (const [id, name, platform] of [[PC, '30家用', 'windows'], [PH, '手機', 'android'], [LAP, '筆電', 'windows']]) await node(db, id, name, platform)
  await db.exec(`insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PH}', '手機', '0.4.0', 'online', now())`)
  return db
}
const node = (db, id, name, platform, { seen = '0 hours', age = '30 days' } = {}) => db.query(`insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at, created_at)
  values ($1, $2, 'k-' || $1, 'bell-' || $1, 'member', '${T1}', '${U1}', 'active', '電腦', $3, now() - $4::interval, now() - $5::interval)`, [id, name, platform, seen, age])
const one = async (db, sql, args) => (await db.query(`select ${sql} r`, args)).rows[0].r
const sent = async (db, from) => (await db.query(`select distinct on (kind, body) kind, body, notice_code code, notice_params params from relay.messages where from_node = $1 order by kind, body, created_at desc`, [from])).rows
const view = async (db, scope, viewer = PH) => {
  const id = await one(db, 'gen_random_uuid()')
  await db.query(`insert into relay.term_views(id, from_node, to_node, status, scope, window_name, expires_at) values ($1, $2, $3, 'accepted', $4, '小文', now() + interval '10 minutes')`, [id, viewer, PC, scope])
  return one(db, 'public.asn_relay_term_view_notice($1, $2)', [PC, id])
}
const alert = (db, peer, kind, fp) => one(db, 'public.asn_relay_device_key_alert($1, $2, $3, $4)', [PC, peer, kind, fp])
const publish = (db, id, pub, user = U1) => one(db, 'public.asn_relay_device_key_publish_signed($1, $2, $3, $4)', [id, pub, 'desktop', user])
const fpOf = (db, pub) => one(db, `left(encode(sha256(convert_to('asn-device-fp-v1' || E'\\n' || $1, 'UTF8')), 'hex'), 16)`, [pub])
const KEY = 'a'.repeat(43), KEY2 = 'b'.repeat(43), FP = '0123456789abcdef'

const SCENES = {
  'notice.view.control': async db => { await view(db, 'input'); return PC },
  'notice.view.watch': async db => { await view(db, 'view'); return PC },
  'notice.device_key.first_unsigned': async db => { await alert(db, PH, 'first', FP); return PC },
  'notice.device_key.first_signed': async db => { await publish(db, PC, KEY2); await publish(db, LAP, KEY); await alert(db, LAP, 'first', await fpOf(db, KEY)); return PC },
  'notice.device_key.changed': async db => { await alert(db, PH, 'changed', FP); return PC },
  'notice.device_key.reissued': async db => { await publish(db, LAP, KEY); await publish(db, LAP, KEY2); return LAP },
  'notice.node_mismatch.other': async db => { await one(db, 'public.asn_relay_node_mismatch_notice($1, $2)', [PC, LAP]); return PC },
  'notice.node_mismatch.unknown': async db => { await one(db, 'public.asn_relay_node_mismatch_notice($1, $2)', [PC, 'nobody']); return PC },
  'notice.new_device.computer': async db => { await node(db, 'new111', '新電腦', 'windows', { age: '1 hour' }); await one(db, 'relay.new_device_check($1)', ['new111']); return 'new111' },
  'notice.new_device.computer_replace': async db => { await node(db, 'old111', '舊電腦', 'windows', { seen: '3 days' }); await node(db, 'new111', '新電腦', 'windows', { age: '1 hour' }); await one(db, 'relay.new_device_check($1)', ['new111']); return 'new111' },
  'notice.new_device.phone_replace': async db => { await node(db, 'old222', '舊手機', 'android', { seen: '3 days' }); await node(db, 'new222', '新手機', 'android', { age: '1 hour' }); await one(db, 'relay.new_device_check($1)', ['new222']); return 'new222' },
}

test('#6506 每一種都有實跑，兩份字串表都有句子', () => {
  assert.deepEqual(Object.keys(SCENES).sort(), CODES)
  for (const code of CODES) assert.ok(zh[code] && en[code], code)
})

for (const code of CODES) {
  test(`#6506 ${code}：帶對的代碼，字串表的繁中代入參數後跟內文逐字相同，英文代得進去`, { skip }, async () => {
    const db = await boot()
    const rows = (await sent(db, await SCENES[code](db))).filter(r => r.code === code)
    assert.equal(rows.length, 1, `寄出 ${rows.length} 種`)
    const [{ kind, body: text, params }] = rows
    assert.equal(kind, `notice:${code.split('.')[1]}`)
    assert.equal(render(zh[code], params), text)
    assert.doesNotMatch(render(en[code], params), /[{}]/)
    const used = t => [...new Set([...t.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort()
    assert.deepEqual(Object.keys(params).sort(), used(zh[code]), '沒有多帶用不到的參數')
  })
}

test('#6506 中文內文跟改之前逐字相同（同一個情境，回復前後各寄一次）', { skip }, async () => {
  for (const code of ['notice.view.control', 'notice.device_key.first_signed', 'notice.node_mismatch.unknown', 'notice.new_device.phone_replace']) {
    const now = await boot(), before = await boot()
    await before.exec(down)
    const bodies = async db => (await sent(db, await SCENES[code](db))).map(r => r.body)
    const [a, b] = [await bodies(now), await bodies(before)]
    assert.ok(a.length && b.length, code)
    assert.deepEqual(a, b, code)
  }
})

test('#6506 電腦名是空的：代碼照帶，參數用畫面上看得到的替代名', { skip }, async () => {
  const db = await boot()
  await db.exec(`update relay.nodes set name = '' where id = '${PH}'`)
  await view(db, 'view')
  const [row] = (await sent(db, PC)).filter(r => r.code === 'notice.view.watch')
  assert.equal(render(zh[row.code], row.params), row.body)
  assert.ok(row.params.from.length > 0)
})

closeAtEnd()
