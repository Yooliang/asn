import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PUSH_THRESHOLD, ADJUST_MUTE } from '../../app/ui/lib/notice/message-table.mjs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const NAME = '20261216210000_account_notice_prefs'
const mig = read(`../migrations/${NAME}.sql`)
const down = read(`../rollback/${NAME}_down.sql`)
const priority = read('../migrations/20261216130000_notice_priority.sql')

const fnText = (s, name) => {
  const start = s.indexOf(`create or replace function ${name}(`)
  return s.slice(start, s.indexOf('$function$;', start) + '$function$;'.length)
}

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const OWNER = '00000000-0000-0000-0000-000000000001'
const STRANGER = '00000000-0000-0000-0000-000000000002'
const BASE = `
create role service_role; create role anon; create role authenticated; create schema relay;
create table relay.tenants (id uuid primary key default gen_random_uuid(), owner_user uuid, features jsonb);
create table relay.nodes (id text primary key, tenant_id uuid);
create table relay.messages (id uuid primary key default gen_random_uuid(), from_node text);
`
const tableOnly = priority.slice(0, priority.indexOf('create or replace function relay.notice_score('))
const oldScore = fnText(priority, 'relay.notice_score')

async function boot({ features = null } = {}) {
  const db = track(new PGlite())
  await db.exec(BASE)
  await db.exec(`${tableOnly}\n${oldScore}\ncommit;`)
  await db.exec(mig)
  const t = (await db.query('insert into relay.tenants (owner_user, features) values ($1, $2) returning id', [OWNER, features])).rows[0].id
  await db.query('insert into relay.nodes (id, tenant_id) values ($1, $2)', ['na', t])
  return db
}
const call = async (db, topic = null, level = null, user = OWNER) => (await db.query('select public.asn_account_notice_prefs($1, $2, $3) as r', [user, topic, level])).rows[0].r
const levels = r => Object.fromEntries(r.items.map(i => [i.topic, i.level]))
const adjust = async db => (await db.query('select features -> $1 as a from relay.tenants where owner_user = $2', ['notice_adjust', OWNER])).rows[0].a
const score = async (db, topic) => (await db.query('select relay.notice_score($1, $2) as s', ['na', topic])).rows[0].s

test('#4568 靜態：門檻與靜音值和畫面訊息表同值，只授權 service_role，回復檔的算分式等於前一版', () => {
  assert.equal(Number(/v_push_at constant int := (\d+);/.exec(mig)?.[1]), PUSH_THRESHOLD)
  assert.equal(Number(/v_mute constant int := (-?\d+);/.exec(mig)?.[1]), ADJUST_MUTE)
  assert.ok(mig.includes('revoke all on function public.asn_account_notice_prefs(uuid, text, text) from public, anon, authenticated;'))
  assert.ok(mig.includes('grant execute on function public.asn_account_notice_prefs(uuid, text, text) to service_role;'))
  assert.equal(fnText(down, 'relay.notice_score'), oldScore)
})

test('#4568 只有要寫的時候才鎖住帳號那一列', () => {
  const fn = fnText(mig, 'public.asn_account_notice_prefs')
  assert.equal((fn.match(/for update;/g) ?? []).length, 1)
  assert.match(fn, /if p_topic is not null or p_level is not null then\s+select \* into v_t from relay\.tenants where owner_user = p_user for update;\s+else\s+select \* into v_t from relay\.tenants where owner_user = p_user;\s+end if;\s+if not found then/)
})

test('#4568 沒設過：回可調的十種與各自預設', { skip }, async () => {
  const db = await boot()
  assert.deepEqual(levels(await call(db)), {
    account_continued: 'push', app_crash: 'push', bridge: 'page', compact: 'page', handoff_wait: 'push',
    inbox_watch: 'page', misroute: 'page', mux_blind: 'page', mux_down: 'page', quota: 'page',
  })
  assert.equal(await adjust(db), null)
})

test('#4568 三顆按鈕換算成分數；選回預設就把那一筆拿掉', { skip }, async () => {
  const db = await boot()
  for (const [topic, level, stored, result] of [
    ['misroute', 'push', 20, 70], ['misroute', 'off', -100, -50], ['misroute', 'page', undefined, 50],
    ['app_crash', 'page', -11, 69], ['app_crash', 'off', -100, -20], ['app_crash', 'push', undefined, 80],
  ]) {
    const r = await call(db, topic, level)
    assert.equal(levels(r)[topic], level, `${topic} ${level}`)
    assert.equal((await adjust(db))[topic], stored, `${topic} ${level} 存值`)
    assert.equal(await score(db, topic), result, `${topic} ${level} 分數`)
  }
})

test('#4568 改一種不動別種，也不動其他帳號設定', { skip }, async () => {
  const db = await boot({ features: { ai_wake_limit: 7, notice_adjust: { quota: 20 } } })
  const r = await call(db, 'bridge', 'off')
  assert.equal(levels(r).quota, 'push')
  assert.deepEqual(await adjust(db), { quota: 20, bridge: -100 })
  assert.equal((await db.query('select features ->> $1 as v from relay.tenants', ['ai_wake_limit'])).rows[0].v, '7')
})

test('#4568 不能調的、不認得的、缺一半的一律拒絕且不寫', { skip }, async () => {
  const db = await boot()
  for (const [topic, level] of [['waiting', 'off'], ['device_key', 'off'], ['nope', 'off'], ['quota', 'loud'], ['quota', null], [null, 'off']]) {
    assert.deepEqual(await call(db, topic, level), { error: 'bad_request' }, `${topic} ${level}`)
  }
  assert.equal(await adjust(db), null)
  assert.deepEqual(await call(db, null, null, STRANGER), { error: 'not_found' })
  assert.deepEqual(await call(db, null, null, null), { error: 'bad_request' })
})

test('#4568 回復檔套完：讀寫函式不在了，算分照舊吃調整值', { skip }, async () => {
  const db = await boot({ features: { notice_adjust: { misroute: 20 } } })
  await db.exec(down)
  assert.equal(await score(db, 'misroute'), 70)
  await assert.rejects(() => call(db), /does not exist/)
  assert.equal((await db.query("select to_regprocedure('relay.notice_feature_score(jsonb, text)') as f")).rows[0].f, null)
})
