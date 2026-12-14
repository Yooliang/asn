// 電腦版意外關閉後重新開啟，通知本人（20261209300000_app_crash_notice.sql，Yooliang/asn#3220，追蹤 #3217）。
// 靜態：security definer＋search_path 空、只授權 service_role、固定內文、限頻參數（同一台每小時最多 2 則）、down 檔。實跑（pglite，沒裝就略過）。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const rd = s => s.replace(/\r+\n/g, '\n')
const mig = rd(fs.readFileSync(new URL('../migrations/20261209300000_app_crash_notice.sql', import.meta.url), 'utf8'))
const down = rd(fs.readFileSync(new URL('../rollback/20261209300000_app_crash_notice_down.sql', import.meta.url), 'utf8'))
const BODY = '這台電腦上的 ASN 剛才意外關閉，現在已重新開啟。關閉期間夥伴會顯示離線，請到名單確認它們都回來了。'

test('靜態：一支函式、security definer、search_path 空、只授權 service_role、固定內文與限頻', () => {
  const body = mig.replace(/^--.*$/gm, '')
  assert.equal((body.match(/create or replace function/g) ?? []).length, 1)
  assert.match(body, /create or replace function public\.asn_relay_app_crash_notice\(p_node text\)/)
  assert.match(body, /security definer\n set search_path to ''/)
  assert.match(body, /revoke all on function public\.asn_relay_app_crash_notice\(text\) from public, anon, authenticated;/)
  assert.match(body, /grant execute on function public\.asn_relay_app_crash_notice\(text\) to service_role;/)
  assert.doesNotMatch(body, /to (public|anon|authenticated)\b/)
  assert.match(body, /asn_relay_send_notice\(p_node, 'app_crash', v_body, 2, interval '1 hour'\)/, '同一台每小時最多 2 則')
  assert.ok(body.includes(`'${BODY}'`), '內文固定')
  assert.equal((body.match(/\(p_node text\)/g) ?? []).length, 1, '只有 p_node 一個參數，沒有可帶文字的參數')
  assert.match(down, /drop function if exists public\.asn_relay_app_crash_notice\(text\);/)
  assert.ok(!/create or replace/.test(down))
})

test('靜態：只讀 relay.nodes，不寫任何資料表', () => {
  const body = mig.replace(/^--.*$/gm, '')
  assert.match(body, /from relay\.nodes where id = p_node and status = 'active'/)
  assert.doesNotMatch(body, /\b(insert into|update|delete from|truncate|drop table|alter table|create table)\b/i)
  assert.equal((body.match(/\bfrom relay\.\w+/g) ?? []).length, 1, '只讀 relay.nodes 一張表')
})

let PGlite = null
PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟，整支失敗、不會無聲略過
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const A = 'aaaaaaaa-0000-0000-0000-00000000000a'

async function boot(sql) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, name text, status text default 'active', owner_user uuid);
    create table relay.sent(node text, topic text, body text, max_n int, win text);
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select u is not null $$;
    -- 假的通知函式：記下參數；依 p_max 以同節點同種類的筆數限流（真實限流在 notice_center_sql 測）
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
  const call = async n => (await q('select public.asn_relay_app_crash_notice($1) r', [n]))[0].r
  const sent = async () => q('select node, topic, body, max_n, win from relay.sent order by ctid')
  return { db, q, call, sent }
}

test('實跑：有擁有者才寄；種類、內文、限頻參數正確；門鈴頻道原樣帶回', { skip }, async () => {
  const { call, sent } = await boot(mig)
  const r = await call('H')
  assert.equal(r.ok, true)
  assert.equal(r.notify, 'sent')
  assert.deepEqual(r.bell_topics, ['bell-x'])
  assert.deepEqual(await sent(), [{ node: 'H', topic: 'app_crash', body: BODY, max_n: 2, win: '01:00:00' }])
})

test('實跑：同一台每小時最多 2 則（第三次被限流），別台不受影響', { skip }, async () => {
  const { call, sent } = await boot(mig)
  assert.equal((await call('H')).notify, 'sent')
  assert.equal((await call('H')).notify, 'sent')
  const third = await call('H')
  assert.equal(third.notify, 'rate_limited')
  assert.equal((await sent()).length, 2)
  assert.equal((await call('H2')).notify, 'sent', '另一台自己算自己的名額')
  assert.equal((await sent()).length, 3)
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
    await assert.rejects(() => db.query(`select public.asn_relay_app_crash_notice('H')`), /permission denied/, role)
    await db.exec('reset role')
  }
  await db.exec('set role service_role')
  const r = (await db.query(`select public.asn_relay_app_crash_notice('H') r`)).rows[0].r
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
  const n = (await db.query(`select count(*)::int n from pg_proc where proname = 'asn_relay_app_crash_notice'`)).rows[0].n
  assert.equal(n, 0)
  await assert.rejects(() => call('H'), /does not exist/)
})

// 全部測試都登記完才掛收尾（檔案前面若有 top-level await，太早掛會在測試開跑前就執行）
closeAtEnd()
