import { track, closeAtEnd, fastPGlite } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PUSH_THRESHOLD } from '../../app/ui/lib/notice/message-table.mjs'

closeAtEnd()

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r+\n/g, '\n')
const NAME = '20261216130000_notice_priority'
const mig = read(`../migrations/${NAME}.sql`)
const down = read(`../rollback/${NAME}_down.sql`)
const web = read('../migrations/20261119200000_web_sessions.sql')
const doc = read('../../docs/通知種類.md')

const sendFn = s => {
  const start = s.indexOf('create or replace function public.asn_relay_send_notice(')
  return s.slice(start, s.indexOf('$function$;', start) + '$function$;'.length)
}
const prevSend = sendFn(web)

function docRows() {
  let head = null
  const rows = []
  for (const line of doc.split('\n')) {
    if (!line.startsWith('|')) { if (rows.length) break; continue }
    const cells = line.trim().slice(1, -1).split('|').map(c => c.trim())
    if (!head) { if (cells.includes('優先序')) head = cells; continue }
    if (/^[-: ]+$/.test(cells.join(''))) continue
    const d = Object.fromEntries(head.map((h, i) => [h, cells[i]]))
    if (d['優先序'] !== '—') rows.push([d['種類代碼'].replace(/`/g, ''), Number(d['優先序']), d['可調'] === '是'])
  }
  return rows
}

const PGlite = await fastPGlite()
const skip = PGlite ? false : '沒有安裝 @electric-sql/pglite'

const OWNER = '00000000-0000-0000-0000-000000000001'
const BASE = `
create role service_role; create role anon; create role authenticated; create schema relay;
create table relay.tenants (id uuid primary key default gen_random_uuid(), owner_user uuid, features jsonb);
create table relay.nodes (id text primary key, tenant_id uuid, owner_user uuid, status text not null default 'active', kind text not null default 'desktop', bell_topic text);
create table relay.messages (id uuid primary key default gen_random_uuid(), from_node text, to_node text, body text, kind text, fanout_id uuid, created_at timestamptz not null default now());
create function public.asn_user_owns_node(uuid, text) returns boolean language sql as $$ select exists (select 1 from relay.nodes where id = $2 and owner_user = $1) $$;
create function public.asn_person_alias(uuid) returns text language sql as $$ select 'u:x' $$;
create function relay.web_denied_notice(text) returns boolean language sql as $$ select false $$;
create function public.asn_relay_send(p_node text, p_agent text, p_to text, p_to_agent text, p_body text, p_reply uuid, p_expects boolean, p_signed uuid, p_signed_ok boolean)
  returns jsonb language plpgsql as $$
  declare v uuid;
  begin
    insert into relay.messages (from_node, to_node, body) values (p_node, p_node, p_body) returning id into v;
    return jsonb_build_object('id', v, 'bell_topic', 't');
  end $$;
`

async function boot({ features = null, apply = true } = {}) {
  const steps = [BASE,
    `insert into relay.tenants (id, owner_user, features) values ('aaaaaaaa-0000-0000-0000-000000000001', '${OWNER}', ${features ? `'${JSON.stringify(features).replace(/'/g, "''")}'::jsonb` : 'null'});
     insert into relay.nodes (id, tenant_id, owner_user) values ('na', 'aaaaaaaa-0000-0000-0000-000000000001', '${OWNER}'), ('nb', 'aaaaaaaa-0000-0000-0000-000000000001', '${OWNER}');`,
    prevSend]
  if (apply) steps.push(mig)
  const db = track(await PGlite.after(steps))
  return db
}
const send = async (db, topic, node = 'na') => (await db.query('select public.asn_relay_send_notice($1, $2, $3, 100) as r', [node, topic, '內文'])).rows[0].r.notify
const take = async (db, node = 'na') => (await db.query('select public.asn_relay_take_notice_push($1) as r', [node])).rows[0].r.push
const sent = async db => (await db.query('select count(*)::int as n from relay.messages')).rows[0].n
const due = async db => (await db.query('select count(*)::int as n from relay.messages where push_due is not null')).rows[0].n

test('#2101 靜態：回復檔的寄送函式與套用前逐字相同（整行註釋除外）', () => {
  assert.equal(sendFn(down), prevSend.split('\n').filter(l => !l.trim().startsWith('--')).join('\n'))
})

test('#2101 靜態：基礎優先序表與 docs/通知種類.md 逐列相同', () => {
  const inSql = [...mig.matchAll(/^ {2}\('([a-z_]+)', (\d+), (true|false)\)/gm)].map(m => [m[1], Number(m[2]), m[3] === 'true'])
  assert.ok(inSql.length > 0)
  const dir = new URL('../migrations/', import.meta.url)
  const later = fs.readdirSync(dir).filter(f => f.endsWith('.sql') && f > `${NAME}.sql`).sort().flatMap(f => (
    [...read(`../migrations/${f}`).matchAll(/insert into relay\.notice_priority \(topic, priority, adjustable\) values \('([a-z_]+)', (\d+), (true|false)\)/g)]
      .map(m => [m[1], Number(m[2]), m[3] === 'true'])))
  const byCode = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  assert.deepEqual([...inSql, ...later].sort(byCode), docRows().sort(byCode))
})

test('#2101 靜態：資料庫的推送門檻與訊息表同值', () => {
  assert.equal(Number(/v_push_at constant int := (\d+);/.exec(mig)?.[1]), PUSH_THRESHOLD)
})

test('#2101 分數到門檻才記要推，取走一次就沒有了', { skip }, async () => {
  const db = await boot()
  assert.equal(await send(db, 'compact'), 'sent')
  assert.equal(await take(db), false, '50 分只進通知頁')
  assert.equal(await send(db, 'app_crash'), 'sent')
  assert.equal(await take(db), true, '80 分要推')
  assert.equal(await take(db), false, '取走就標掉，不會推第二次')
  assert.equal(await due(db), 0)
})

test('#2101 本人調整值：加高會推、關掉不寄、要你動手的不吃調整、亂填當沒填', { skip }, async () => {
  const db = await boot({ features: { notice_adjust: { compact: 30, app_crash: -100, waiting: -100, misroute: 'abc' } } })
  assert.equal(await send(db, 'compact'), 'sent')
  assert.equal(await take(db), true)
  const before = await sent(db)
  assert.equal(await send(db, 'app_crash'), 'skipped')
  assert.equal(await sent(db), before, '關掉的種類不寫進信箱')
  assert.equal(await send(db, 'waiting'), 'sent')
  assert.equal(await take(db), true)
  assert.equal(await send(db, 'misroute'), 'sent')
  assert.equal(await take(db), false)
})

test('#2101 過了兩分鐘沒取的不再推，順手標掉', { skip }, async () => {
  const db = await boot()
  await send(db, 'waiting')
  await db.exec("update relay.messages set push_due = now() - interval '3 minutes'")
  assert.equal(await take(db), false)
  assert.equal(await due(db), 0)
})

test('#2101 只取這台寄的，別台的留著', { skip }, async () => {
  const db = await boot()
  await send(db, 'waiting', 'nb')
  assert.equal(await take(db, 'na'), false)
  assert.equal(await take(db, 'nb'), true)
})

test('#2101 回復檔套完回到套用前：欄位與函式拿掉，寄送照舊', { skip }, async () => {
  const db = await boot({ features: { notice_adjust: { app_crash: -100 } } })
  await db.exec(down)
  assert.equal(await send(db, 'app_crash'), 'sent')
  const left = (await db.query("select count(*)::int as n from information_schema.columns where table_schema = 'relay' and column_name = 'push_due'")).rows[0].n
  assert.equal(left, 0)
})
