// #2768「夥伴有沒有被封存」收成一支函式：20261208180000_partner_archived_one.sql
// 實跑（pglite，沒裝就略過）：套 repo 真實 migration 整鏈；同一個資料庫套用前後比名單與群組判斷的回傳。
import { closeAtEnd } from './_pglite_close.mjs'
import { boot, files, read, skip, T1, T2, PC, OTHER, P } from './_partner_sync_boot.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()
const F = '20261208180000_partner_archived_one.sql'
const mig = read(F)
const down = read(`../rollback/${F.replace('.sql', '_down.sql')}`)
const body = (sql, name) => {
  const s = sql.toLowerCase().indexOf(`create or replace function ${name}(`)
  assert.ok(s >= 0, name)
  return sql.slice(s, sql.indexOf('$function$;', sql.toLowerCase().indexOf('$function$', s) + 5) + 11)
}
const code = sql => sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
const squash = s => code(s).replace(/\s+/g, ' ').replace(/\( /g, '(').trim().toLowerCase() // 左括號後換行與否不算差異
const LIST_PREV = '20261205140000_offline_partners_list.sql'
const GROUP_PREV = '20261206130000_group_own_partner.sql'

// 原本那個判斷式（空白壓平、小寫後）：換成呼叫新函式之後，其餘要一字不差
const exists = (cond) => `exists (select 1 from relay.partner_archives a where a.tenant_id is not distinct from p_tenant and (${cond}))`
const call = (id, oldKey) => `relay.partner_archived(p_tenant, ${id}, ${oldKey})`
const roster = `'n:' || n.id || '/' || r.name`
const known = `'n:' || n.id || '/' || p.current_name`
const member = `'n:' || p.node || '/' || p.current_name`

test('靜態：兩支函式只有封存判斷換成呼叫，其餘與上一版一字不差；回復檔逐字＝上一版', () => {
  assert.equal(files.filter(f => f.startsWith('20261208180000_')).length, 1, '版本號沒撞')
  const expectedList = squash(body(read(LIST_PREV), 'public.asn_relay_list'))
    .replaceAll(exists(`a.key = ${roster} or a.key = pt.partner_id`), call('pt.partner_id', roster))
    .replaceAll(exists(`a.key = p.partner_id or a.key = ${known}`), call('p.partner_id', known))
  assert.equal(squash(body(mig, 'public.asn_relay_list')), expectedList)
  const expectedGroup = squash(body(read(GROUP_PREV), 'relay.group_own_partner'))
    .replace(exists(`a.key = p.partner_id or a.key = ${member}`), call('p.partner_id', member))
  assert.equal(squash(body(mig, 'relay.group_own_partner')), expectedGroup)
  assert.equal(squash(body(down, 'public.asn_relay_list')), squash(body(read(LIST_PREV), 'public.asn_relay_list')))
  assert.equal(squash(body(down, 'relay.group_own_partner')), squash(body(read(GROUP_PREV), 'relay.group_own_partner')))
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(code(sql), /drop table|drop column|truncate|alter table|create table|delete from|update relay|insert into|grant [^;]*to (anon|authenticated|public)/i)
  }
  assert.match(code(down), /drop function if exists relay\.partner_archived\(uuid, text, text\);/)
})

// 一個帳號裡四種夥伴：編號鍵封存、舊格式鍵封存、沒封存、別帳號用同一把鍵封存（不能影響）；各有在線、離線名單列、只剩夥伴資料三種樣子
const KINDS = ['編號', '舊鍵', '沒封', '別帳']
const OLD_KEYS = ['n:wrk9b2/舊鍵在線', 'n:wrk9b2/舊鍵離線', 'n:wrk9b2/舊鍵已關']
const SHAPES = ['在線', '離線', '已關']
const idOf = (shape, kind) => P(SHAPES.indexOf(shape) * 10 + KINDS.indexOf(kind) + 1)

async function seed(db) {
  const add = (shape, kind) => db.query(`insert into relay.partners(partner_id, tenant_id, node, current_name, engine, last_active_at, updated_at)
    values ($1, $2, $3, $4, 'claude', now() - interval '1 day', now() - interval '1 day')`, [idOf(shape, kind), T1, PC, kind + shape])
  const archive = (tenant, key, node) => db.query(`insert into relay.partner_archives(tenant_id, key, node, name, archived_by) values ($1, $2, $3, '甲', $3)`, [tenant, key, node])
  for (const shape of SHAPES) for (const kind of KINDS) await add(shape, kind)
  const windows = ['在線', '離線'].flatMap(shape => KINDS.map(kind => ({ name: kind + shape, status: 'idle', engine: 'claude', partner_id: idOf(shape, kind) })))
  await db.query(`select public.asn_relay_roster($1, $2::jsonb)`, [PC, JSON.stringify(windows)])
  await db.query(`update relay.roster set seen_at = now() - interval '2 hours' where node = $1 and name like '%離線'`, [PC])
  for (const shape of SHAPES) {
    await archive(T1, idOf(shape, '編號'), PC)
    await archive(T1, OLD_KEYS[SHAPES.indexOf(shape)], PC)
    await archive(T2, idOf(shape, '別帳'), OTHER)
  }
}
const list = async db => (await db.query(`select public.asn_relay_list($1::uuid)::text r`, [T1])).rows[0].r
const groupOk = async db => (await db.query(
  `select string_agg(p.current_name || '=' || relay.group_own_partner(p.node || '~' || p.current_name, $1::uuid), ',' order by p.partner_id) r from relay.partners p`, [T1])).rows[0].r
const snapshot = async db => ({ list: await list(db), group: await groupOk(db) })

test('實跑：套用前後、回復後，名單與群組判斷的回傳逐字相同', { skip }, async () => {
  const db = await boot(f => f < F)
  await seed(db)
  const before = await snapshot(db)
  await db.exec(mig)
  assert.deepEqual(await snapshot(db), before)
  await db.exec(down)
  assert.deepEqual(await snapshot(db), before)
  // 對照組：資料真的走到三種樣子、封存與沒封存都有
  const node = JSON.parse(before.list).find(n => n.id === PC)
  const flags = Object.fromEntries([...node.agents, ...node.offline_agents].map(a => [a.name, a.archived]))
  for (const shape of ['在線', '離線']) assert.deepEqual(KINDS.map(k => flags[k + shape]), [true, true, false, false], shape)
  assert.deepEqual(KINDS.map(k => flags[`${k}已關`]), [undefined, undefined, false, false], '已關且封存的不列出')
  assert.match(before.group, /編號在線=false,舊鍵在線=false,沒封在線=true,別帳在線=true/)
})

test('實跑：新函式——編號鍵、舊格式鍵算封存；別帳號的同一把鍵不算；沒帶編號仍認舊格式鍵；用戶端呼叫不到', { skip }, async () => {
  const db = await boot(f => f <= F)
  await seed(db)
  const archived = async (tenant, id, oldKey) => (await db.query(`select relay.partner_archived($1::uuid, $2, $3) r`, [tenant, id, oldKey])).rows[0].r
  assert.equal(await archived(T1, idOf('在線', '編號'), 'n:wrk9b2/沒有這把'), true)
  assert.equal(await archived(T1, idOf('在線', '舊鍵'), OLD_KEYS[0]), true)
  assert.equal(await archived(T1, idOf('在線', '沒封'), 'n:wrk9b2/沒封在線'), false)
  assert.equal(await archived(T1, idOf('在線', '別帳'), 'n:wrk9b2/別帳在線'), false)
  assert.equal(await archived(T2, idOf('在線', '別帳'), 'n:wrk9b2/別帳在線'), true)
  assert.equal(await archived(T1, null, OLD_KEYS[0]), true)
  assert.equal(await archived(T1, null, null), false)
  assert.equal(await archived(null, idOf('在線', '編號'), OLD_KEYS[0]), false, '沒有帳號的呼叫看不到別人的封存')
  for (const role of ['anon', 'authenticated']) {
    const r = await db.query(`select has_function_privilege($1, 'relay.partner_archived(uuid, text, text)', 'execute') r`, [role])
    assert.equal(r.rows[0].r, false, role)
  }
})

// 之後又有人在別的函式裡自己判斷一次，這支會紅
test('實跑：整條 migration 套完，讀封存表的資料庫函式只有登記的這幾支，名單函式只剩列鍵那一處', { skip }, async () => {
  const db = await boot(() => true)
  const rows = (await db.query(`select n.nspname || '.' || p.proname f, p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prosrc ilike '%partner_archives%' order by 1`)).rows
  assert.deepEqual(rows.map(r => r.f), [
    'public.asn_relay_list',            // 只列出節點全部封存鍵（archived_keys）
    'public.asn_relay_partner_archive', // 寫入封存
    'public.asn_relay_partner_sync',    // 重新回報時自動解除
    'relay.messages_unarchive_sender',  // 寄信時自動解除
    'relay.partner_archived',           // 判斷有沒有被封存（唯一一份）
  ])
  const listSrc = rows.find(r => r.f === 'public.asn_relay_list').s
  assert.equal(listSrc.match(/partner_archives/g).length, 1)
  assert.match(listSrc, /'archived_keys', coalesce\(\(select jsonb_agg\(a\.key order by a\.key\) from relay\.partner_archives a/)
})
