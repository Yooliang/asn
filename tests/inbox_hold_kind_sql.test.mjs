// #2548：扣信通知分種類（20261129300000_inbox_hold_kind.sql）。
// 1. 靜態：先刪四參數舊版再建五參數新版（不並存）、只授權 service_role、回復檔換回上一版（本體逐字等於上一支 migration 的定義）。
// 2. 實跑（有安裝 @electric-sql/pglite 時）：登入失效（auth）寄 login 種類、說重新登入、不寫額度；額度（quota）、沒帶（舊版電腦端）、亂值都照舊寄額度那句；
//    暫停期間重複設值不再寄、超過上限那句 auth 也改寫重新登入；限流照既有（同一節點同一種類每小時 3 封）；
//    回復檔套用後 auth 也退回舊行為（證明守門有效）。
import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const F = '20261129300000_inbox_hold_kind.sql'
const PREV = '20261124100000_unnamed_device_label.sql'
const SIG5 = 'asn_relay_set_inbox_hold(text, timestamptz, integer, boolean, text)'
const SIG4 = 'asn_relay_set_inbox_hold(text, timestamptz, integer, boolean)'
const rd = s => s.replace(/\r+\n/g, '\n')
const mig = rd(fs.readFileSync(new URL(`../supabase/migrations/${F}`, import.meta.url), 'utf8'))
const down = rd(fs.readFileSync(new URL(`../supabase/sql/rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8'))
const prev = rd(fs.readFileSync(new URL(`../supabase/migrations/${PREV}`, import.meta.url), 'utf8'))
const fnBlock = (sql, sig) => {
  const s = sql.indexOf(`create or replace function public.asn_relay_set_inbox_hold(${sig}`)
  assert.ok(s >= 0, sig)
  return sql.slice(s, sql.indexOf('$function$;', sql.indexOf('as $function$', s)) + 11)
}

test('靜態：刪舊四參數版、建五參數新版、只授權 service_role；回復檔換回上一版本體', () => {
  const files = fs.readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter(f => f.endsWith('.sql')).sort()
  assert.ok(files.indexOf(F) > files.indexOf(PREV), '編號在上一版之後')
  assert.equal(files.filter(f => f.startsWith('20261129300000_')).length, 1, '版本號沒撞')
  for (const f of [mig, down]) { assert.match(f, /^begin;$/m); assert.match(f, /^commit;$/m) }
  assert.ok(mig.includes(`drop function if exists public.${SIG4};`))
  assert.equal((mig.match(/^create or replace function/gim) ?? []).length, 1)
  assert.match(mig, /security definer\s+set search_path to ''/)
  assert.ok(mig.includes(`revoke all on function public.${SIG5.replace('asn_relay_set_inbox_hold', 'asn_relay_set_inbox_hold')} from public, anon, authenticated;`))
  assert.ok(mig.includes(`grant execute on function public.${SIG5} to service_role;`))
  assert.doesNotMatch(mig.replace(/^--.*$/gm, ''), /grant [^;]*to (anon|authenticated|public)|create table|alter table|truncate/i)
  // 回復檔：刪新版、換回上一版（函式本體逐字相同）
  assert.ok(down.includes(`drop function if exists public.${SIG5};`))
  assert.ok(down.includes(fnBlock(prev, 'p_node text, p_until timestamptz, p_held integer default 0, p_capped boolean default false)')), '回復檔本體要逐字等於上一版')
  assert.ok(down.includes(`grant execute on function public.${SIG4} to service_role;`))
  assert.doesNotMatch(down, /drop column|drop table/i)
  // 新版：auth 才改寄 login，其餘寄 quota；兩種都只經 asn_relay_send_notice
  assert.match(mig, /asn_relay_send_notice\(p_node, case when v_auth then 'login' else 'quota' end, v_body, 3, interval '1 hour'\)/)
  assert.doesNotMatch(mig.replace(/^--.*$/gm, ''), /asn_relay_send\(/)
})

let PGlite = null
PGlite = await fastPGlite() // 沒裝回 null（略過實跑）；其他錯誤照丟，整支失敗、不會無聲略過
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'
const OWNER = 'bbbbbbbb-0000-0000-0000-000000000001'

async function setup({ rollback = false } = {}) {
  const db = track(new PGlite())
  await db.exec(`create role service_role; create role anon; create role authenticated; create schema relay;
    create table relay.nodes(id text primary key, status text default 'active', owner_user uuid, name text, inbox_hold_until timestamptz);
    create table relay.notices(id serial primary key, node text, topic text, body text, at timestamptz default now());
    insert into relay.nodes(id, owner_user, name) values ('H', '${OWNER}', '家用機'), ('W', '${OWNER}', '工作機'), ('B', '${OWNER}', null);
    create function relay.device_label(p text) returns text language sql as $$ select '電腦（' || upper(right(p, 4)) || '）' $$;
    create function public.asn_user_owns_node(u uuid, n text) returns boolean language sql as $$ select n <> 'W' $$;
    create function public.asn_relay_send_notice(p_node text, p_topic text, p_body text, p_limit integer default 3, p_window interval default interval '1 hour') returns jsonb language plpgsql as $$
      begin
        if (select count(*) from relay.notices where node = p_node and topic = p_topic and at > now() - p_window) >= p_limit then
          return jsonb_build_object('ok', true, 'notify', 'rate_limited', 'bell_topics', '[]'::jsonb);
        end if;
        insert into relay.notices(node, topic, body) values (p_node, p_topic, p_body);
        return jsonb_build_object('ok', true, 'notify', 'sent', 'bell_topics', jsonb_build_array('bell-1'));
      end $$;`)
  // 先裝上一版（四參數），再套新 migration；要驗回復就再套回復檔
  const old = fnBlock(prev, 'p_node text, p_until timestamptz, p_held integer default 0, p_capped boolean default false)')
  await db.exec(`${old}\ngrant execute on function public.${SIG4} to service_role;`)
  await db.exec(mig)
  if (rollback) await db.exec(down)
  return db
}
const set = async (db, node, until, held, capped, kind) =>
  (await db.query('select public.asn_relay_set_inbox_hold($1, $2::timestamptz, $3, $4, $5) r', [node, until, held ?? 0, capped ?? false, kind ?? null])).rows[0].r
const set4 = async (db, node, until, held) => (await db.query('select public.asn_relay_set_inbox_hold($1, $2::timestamptz, $3, false) r', [node, until, held ?? 0])).rows[0].r
const notices = async (db, node) => (await db.query('select topic, body from relay.notices where node = $1 order by id', [node])).rows
const ahead = h => new Date(Date.now() + h * 3_600_000).toISOString()

test('實跑（pglite）：auth 寄 login 種類、說重新登入、不寫額度', { skip }, async () => {
  const db = await setup()
  const r = await set(db, 'H', ahead(1), 5, false, 'auth')
  assert.deepEqual([r.ok, r.notify, r.bell_topics], [true, 'sent', ['bell-1']])
  const m = await notices(db, 'H')
  assert.equal(m.length, 1)
  assert.equal(m[0].topic, 'login')
  assert.equal(m[0].body, '家用機：Claude 登入失效\n收到的信先留著（扣住 5 封）。請到「家用機」重新登入 Claude，登入好後會自動轉交。')
  assert.doesNotMatch(m[0].body, /額度|重置/)
  // 名字空白：用共用的後備寫法
  await set(db, 'B', ahead(1), 1, false, 'auth')
  assert.match((await notices(db, 'B'))[0].body, /^電腦（B）：Claude 登入失效\n.*請到「電腦（B）」重新登入/s)
})

test('實跑（pglite）：quota、沒帶（舊版電腦端）、看不懂的值都照舊寄額度那句', { skip }, async () => {
  const db = await setup()
  for (const [node, kind] of [['H', 'quota'], ['B', null], ['W', 'whatever']]) {
    await db.exec(`update relay.nodes set owner_user = '${OWNER}' where id = '${node}'`)
    await set(db, node, ahead(3), 5, false, kind)
  }
  const h = await notices(db, 'H'), b = await notices(db, 'B')
  assert.equal(h[0].topic, 'quota')
  assert.match(h[0].body, /^家用機：Claude 額度用完\n收發室約 \d\d:\d\d（台北）重置；扣住 5 封，重置後自動轉交。$/)
  assert.equal(b[0].topic, 'quota')
  assert.equal((await notices(db, 'W')).length, 0, '擁有者核對不過的只設時間不寄（stub：W）')
  // 舊版電腦端的四參數呼叫（Edge 沒帶 p_kind）：同樣照舊
  const db2 = await setup()
  await set4(db2, 'H', ahead(3), 2)
  assert.equal((await notices(db2, 'H'))[0].topic, 'quota')
})

test('實跑（pglite）：去重與限流照既有——暫停中重複設值不再寄；超過上限那句 auth 改寫重新登入；同一種類每小時 3 封', { skip }, async () => {
  const db = await setup()
  assert.equal((await set(db, 'H', ahead(3), 5, false, 'auth')).notify, 'sent')
  assert.equal((await set(db, 'H', ahead(3), 6, false, 'auth')).notify, 'skipped')
  assert.equal((await set(db, 'H', ahead(5), 9, false, 'quota')).notify, 'skipped', '暫停中種類變了也不重寄')
  assert.equal((await notices(db, 'H')).length, 1)
  assert.equal((await set(db, 'H', ahead(5), 200, true, 'auth')).notify, 'sent')
  const m = await notices(db, 'H')
  assert.equal(m.length, 2)
  assert.equal(m[1].topic, 'login')
  assert.match(m[1].body, /已達上限\n超過的先不收（留在伺服器，重新登入後再處理）。/)
  // 清掉後再開始：第 3 封寄；第 4 封被每小時 3 封擋下（種類 login 自己算）
  await set(db, 'H', null)
  assert.equal((await set(db, 'H', ahead(2), 1, false, 'auth')).notify, 'sent')
  await set(db, 'H', null)
  assert.equal((await set(db, 'H', ahead(2), 1, false, 'auth')).notify, 'rate_limited')
  assert.equal((await notices(db, 'H')).length, 3)
  assert.ok((await db.query(`select inbox_hold_until from relay.nodes where id = 'H'`)).rows[0].inbox_hold_until, '限流只擋信，時間仍設')
  // 額度那邊的名額自己算，不被 login 用掉
  assert.equal((await set(db, 'H', null)) .ok, true)
  assert.equal((await set(db, 'H', ahead(2), 1, false, 'quota')).notify, 'sent')
})

test('還原驗證：套回復檔後 auth 也退回舊行為（寄額度那句）、四參數呼叫照常、五參數函式不見', { skip }, async () => {
  const db = await setup({ rollback: true })
  assert.equal((await db.query(`select count(*)::int n from pg_proc where proname = 'asn_relay_set_inbox_hold'`)).rows[0].n, 1, '只剩一支')
  await assert.rejects(() => set(db, 'H', ahead(1), 1, false, 'auth'), /does not exist|function/i)
  const r = await set4(db, 'H', ahead(3), 4)
  assert.equal(r.notify, 'sent')
  assert.equal((await notices(db, 'H'))[0].topic, 'quota')
  assert.match((await notices(db, 'H'))[0].body, /Claude 額度用完/)
})

closeAtEnd()
