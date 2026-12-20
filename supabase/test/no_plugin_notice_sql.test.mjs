import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = s => s.replace(/\r+\n/g, '\n')
const mig = rd(fs.readFileSync(new URL('../migrations/20261221100000_no_plugin_notice.sql', import.meta.url), 'utf8'))
const down = rd(fs.readFileSync(new URL('../rollback/20261221100000_no_plugin_notice_down.sql', import.meta.url), 'utf8'))
const TAIL = '：有夥伴視窗沒有載入 ASN 外掛\n沒有外掛，夥伴的回信要靠命令列寄出，ASN 已經這樣提示它們，信照樣送得到。想讓回信走原本的路，請到這台電腦的 ASN 設定安裝外掛，再重開那些夥伴視窗。'
const bodyOf = name => name + TAIL

test('靜態：一支函式、security definer、search_path 空、只授權 service_role、固定內文與限頻', () => {
  const body = mig
  assert.equal((body.match(/create or replace function/g) ?? []).length, 1)
  assert.match(body, /create or replace function public\.asn_relay_no_plugin_notice\(p_node text\)/)
  assert.match(body, /security definer\n set search_path to ''/)
  assert.match(body, /revoke all on function public\.asn_relay_no_plugin_notice\(text\) from public, anon, authenticated;/)
  assert.match(body, /grant execute on function public\.asn_relay_no_plugin_notice\(text\) to service_role;/)
  assert.doesNotMatch(body, /to (public|anon|authenticated)\b/)
  assert.match(body, /asn_relay_send_notice\(p_node, 'no_plugin', v_body, 1, interval '7 days'\)/, '同一台 7 天最多 1 則')
  assert.ok(body.includes("|| '：有夥伴視窗沒有載入 ASN 外掛' || E'\\n'"), '標題固定')
  assert.ok(body.includes(TAIL.split('\n')[1]), '內文固定')
  assert.equal((body.match(/\(p_node text\)/g) ?? []).length, 1, '只有 p_node 一個參數，沒有可帶文字的參數')
  assert.match(down, /drop function if exists public\.asn_relay_no_plugin_notice\(text\);/)
  assert.ok(!/create or replace/.test(down))
  assert.match(down, /delete from relay\.notice_priority where topic = 'no_plugin';/)
  assert.match(body, /insert into relay\.notice_priority \(topic, priority, adjustable\) values \('no_plugin', 50, false\)/, '要你動手：不給調')
})

test('靜態：只讀 relay.nodes，不寫任何資料表', () => {
  const body = mig
  assert.match(body, /from relay\.nodes where id = p_node and status = 'active'/)
  assert.doesNotMatch(body.replace(/insert into relay\.notice_priority[^;]*;/, ''), /\b(insert into|update|delete from|truncate|drop table|alter table|create table)\b/i)
  assert.equal((body.match(/\bfrom relay\.\w+/g) ?? []).length, 1, '只讀 relay.nodes 一張表')
})

let PGlite = null
PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const A = 'aaaaaaaa-0000-0000-0000-00000000000a'

async function boot(sql) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, status text default 'active', owner_user uuid);
    create table relay.notice_priority(topic text primary key, priority integer, adjustable boolean);
    create table relay.sent(node text, topic text, body text, max_n int, win text);
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select u is not null $$;
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_max integer, p_win interval) returns jsonb language plpgsql as $$
      begin
        if (select count(*) from relay.sent where node = p_node and topic = p_topic) >= p_max then
          return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
        end if;
        insert into relay.sent values (p_node, p_topic, p_body, p_max, p_win::text);
        return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', '["bell-x"]'::jsonb);
      end $$;
    insert into relay.nodes(id, name, owner_user) values ('H', '30家用', '${A}'), ('H2', '另一台', '${A}'), ('NOOWNER', '無主', null);
    insert into relay.nodes(id, name, status, owner_user) values ('OFF', '停用', 'disabled', '${A}');`)
  await db.exec(sql)
  const q = async (t, a) => (await db.query(t, a)).rows
  const call = async n => (await q('select public.asn_relay_no_plugin_notice($1) r', [n]))[0].r
  const sent = async () => q('select node, topic, body, max_n, win from relay.sent order by ctid')
  return { db, q, call, sent }
}

test('實跑：有擁有者才寄；種類、內文、限頻參數正確；門鈴頻道原樣帶回', { skip }, async () => {
  const { q, call, sent } = await boot(mig)
  const r = await call('H')
  assert.equal(r.ok, true)
  assert.equal(r.notify, 'sent')
  assert.deepEqual(r.bell_topics, ['bell-x'])
  assert.deepEqual(await sent(), [{ node: 'H', topic: 'no_plugin', body: bodyOf('30家用'), max_n: 1, win: '7 days' }])
  assert.deepEqual(await q(`select topic, priority, adjustable from relay.notice_priority`), [{ topic: 'no_plugin', priority: 50, adjustable: false }])
})

test('實跑：同一台 7 天最多 1 則（第二次被限流），別台不受影響', { skip }, async () => {
  const { call, sent } = await boot(mig)
  assert.equal((await call('H')).notify, 'sent')
  assert.equal((await call('H')).notify, 'rate_limited')
  assert.equal((await sent()).length, 1)
  assert.equal((await call('H2')).notify, 'sent', '另一台自己算自己的名額')
  assert.equal((await sent()).length, 2)
})

test('實跑：節點沒有擁有者不寄；找不到或停用的節點回 forbidden', { skip }, async () => {
  const { call, sent } = await boot(mig)
  const r = await call('NOOWNER')
  assert.equal(r.ok, true)
  assert.equal(r.notify, 'skipped')
  assert.equal((await call('沒有這台')).error, 'forbidden')
  assert.equal((await call('OFF')).error, 'forbidden')
  assert.equal((await sent()).length, 0)
})

test('實跑：擁有者對不上這台（asn_user_owns_node 回 false）也不寄', { skip }, async () => {
  const { db, call, sent } = await boot(mig)
  await db.exec(`create or replace function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select false $$;`)
  const r = await call('H')
  assert.equal(r.notify, 'skipped')
  assert.equal((await sent()).length, 0)
})

test('實跑：只有 service_role 能呼叫', { skip }, async () => {
  const { db } = await boot(mig)
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`set role ${role}`)
    await assert.rejects(() => db.query(`select public.asn_relay_no_plugin_notice('H')`), /permission denied/, role)
    await db.exec('reset role')
  }
  await db.exec('set role service_role')
  const r = (await db.query(`select public.asn_relay_no_plugin_notice('H') r`)).rows[0].r
  await db.exec('reset role')
  assert.equal(r.notify, 'sent')
})

test('實跑：寄通知失敗（寄信函式回錯誤）時回 failed，不丟例外、不帶門鈴', { skip }, async () => {
  const { db, call } = await boot(mig)
  await db.exec(`create or replace function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_max integer, p_win interval) returns jsonb language sql as $$ select jsonb_build_object('error', 'bad_body') $$;`)
  const r = await call('H')
  assert.equal(r.ok, true)
  assert.equal(r.notify, 'failed')
  assert.deepEqual(r.bell_topics, [])
})

test('實跑：down 檔跑下去函式就不見', { skip }, async () => {
  const { db, call } = await boot(mig)
  assert.equal((await call('H')).notify, 'sent')
  await db.exec(down)
  const n = (await db.query(`select count(*)::int n from pg_proc where proname = 'asn_relay_no_plugin_notice'`)).rows[0].n
  assert.equal(n, 0)
  assert.equal((await db.query(`select count(*)::int n from relay.notice_priority`)).rows[0].n, 0)
  await assert.rejects(() => call('H'), /does not exist/)
})

closeAtEnd()

closeAtEnd()
