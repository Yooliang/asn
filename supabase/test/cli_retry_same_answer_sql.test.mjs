import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { changedTables, snapshot } from './_relay_entry.mjs'
import { guest, id, pc, phone, PID, post, skip, world } from './_retry_world.mjs'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261228140000_cli_retry_same_answer.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const REQ = 'public.asn_relay_group_confirm_request', STATUS = 'public.asn_relay_group_confirm_status', CARD = 'public.asn_relay_room_card_request'
const BEFORE = { [REQ]: '20261228100000_confirm_summary_one_line.sql', [STATUS]: '20261227530000_left_confirm_closed_invite.sql', [CARD]: '20261227550000_card_empty_used.sql' }
const fnOf = (sql, fn) => {
  const i = sql.indexOf(`create or replace function ${fn}(`)
  assert.ok(i >= 0, fn)
  return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length)
}
const PC = 'wrk9b2', PID2 = 'p_' + '2'.repeat(20)

test('#8512 靜態：從最後一版改、編號是最後一個選填參數、只給 service_role；回復檔換回上一版並拿掉欄位', () => {
  assert.equal(migrationFiles().filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  for (const [fn, prev] of Object.entries(BEFORE)) {
    assert.equal(migrationFiles().filter(f => f < F && readMigration(f).includes(`create or replace function ${fn}(`)).at(-1), prev, fn)
    assert.equal(fnOf(down, fn), fnOf(readMigration(prev), fn), fn)
    assert.equal(/p_client_id uuid default null\)/.test(fnOf(mig, fn)), fn !== CARD, fn)
    for (const sql of [mig, down]) {
      const tail = sql.slice(sql.indexOf(fnOf(sql, fn)) + fnOf(sql, fn).length).split('\n').slice(1, 3)
      assert.ok(tail[0].startsWith(`revoke all on function ${fn}(`) && tail[0].endsWith('from public, anon, authenticated;'), tail[0])
      assert.ok(tail[1].startsWith(`grant execute on function ${fn}(`) && tail[1].endsWith('to service_role;'), tail[1])
    }
  }
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|delete from|truncate/i)
  }
  assert.doesNotMatch(mig, /drop (table|column)/i)
})

const askBody = (w, extra = {}) => post(pc, { room: w.room, as_agent: 'p01', kind: 'spend', summary: '付款 3 萬', client_id: id(800), ...extra })
const statusBody = (cid, extra = {}) => post(pc, { as_agent: 'p01', id: cid, consume: true, client_id: id(810), ...extra })
const cardBody = (w, extra = {}) => post(pc, { room: w.room, partner_id: PID, seq: w.asked, summary: '改首頁標題', again: true, ...extra })
const says = async (w, head) => (await w.db.query('select count(*)::int n from relay.room_messages where room_id = $1 and body like $2', [w.room, `%${head}%`])).rows[0].n
const decide = (w, cid, approve = true) => w.ok('group_confirm_decide', post(phone, { room: w.room, id: cid, approve }))

async function second(w) {
  await w.db.exec(`insert into relay.roster(node, name, engine, seen_at, partner_id) values ('${PC}', 'p02', 'claude', now(), '${PID2}');
    insert into relay.partners(partner_id, tenant_id, node, current_name) select '${PID2}', tenant_id, '${PC}', 'p02' from relay.nodes where id = '${PC}';
    insert into relay.room_members(room_id, member, role, joined_via) values ('${w.room}', '${PC}~p02', 'member', 'manual');`)
}

test('#8512 主人同意了，查放行的回應斷掉：同一個編號再查幾次都說可以做；換編號或沒帶編號就是用過了', { skip }, async () => {
  const w = await world()
  const { id: cid } = await w.ok('room_confirm_request', askBody(w))
  assert.deepEqual(await w.ok('room_confirm_status', statusBody(cid)), { status: 'pending' })
  await decide(w, cid)
  const first = await w.ok('room_confirm_status', statusBody(cid))
  assert.deepEqual(first, { status: 'approved', consumed: true })
  const once = await snapshot(w.db)
  assert.deepEqual(await w.ok('room_confirm_status', statusBody(cid)), first)
  assert.deepEqual(await w.ok('room_confirm_status', statusBody(cid, { consume: false })), { status: 'approved', consumed: false })
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
  for (const other of [{ client_id: id(811) }, { client_id: undefined }, { client_id: id(811), consume: false }]) {
    assert.deepEqual(await w.ok('room_confirm_status', statusBody(cid, other)), { status: 'used' }, JSON.stringify(other))
  }
})

test('#8512 同一個編號也不能多做：別的夥伴拿不到、過了 24 小時就過期、別張確認要各自同意', { skip }, async () => {
  const w = await world()
  await second(w)
  const a = await w.ok('room_confirm_request', askBody(w))
  const b = await w.ok('room_confirm_request', askBody(w, { summary: '付款 5 萬', client_id: id(801) }))
  await decide(w, a.id)
  await w.ok('room_confirm_status', statusBody(a.id))
  assert.deepEqual(await w.ok('room_confirm_status', statusBody(b.id)), { status: 'pending' })
  assert.equal((await w.call('room_confirm_status', statusBody(a.id, { as_agent: 'p02' }))).status, 404)
  await w.db.query("update relay.room_confirms set expires_at = now() - interval '1 second' where id = $1", [a.id])
  assert.deepEqual(await w.ok('room_confirm_status', statusBody(a.id)), { status: 'expired' })
  await decide(w, b.id, false)
  assert.deepEqual(await w.ok('room_confirm_status', statusBody(b.id)), { status: 'denied' })
})

test('#8512 沒帶編號的舊版查放行：照舊第一次可以做、第二次就是用過了，之後帶編號也救不回來', { skip }, async () => {
  const w = await world()
  const { id: cid } = await w.ok('room_confirm_request', askBody(w))
  await decide(w, cid)
  const old = statusBody(cid, { client_id: undefined })
  assert.deepEqual(await w.ok('room_confirm_status', old), { status: 'approved', consumed: true })
  for (const q of [old, statusBody(cid)]) assert.deepEqual(await w.ok('room_confirm_status', q), { status: 'used' })
})

test('#8512 請主人確認的回應斷掉再送：群組只有一則，回原本那張，不敲門鈴；滿五筆時重送也一樣', { skip }, async () => {
  const w = await world()
  const first = await w.call('room_confirm_request', askBody(w))
  assert.ok(first.status === 200 && first.sent.length > 0)
  for (let i = 1; i < 5; i++) await w.ok('room_confirm_request', askBody(w, { client_id: id(800 + i) }))
  assert.equal((await w.call('room_confirm_request', askBody(w, { client_id: id(809) }))).status, 429)
  const once = await snapshot(w.db)
  const again = await w.call('room_confirm_request', askBody(w))
  assert.deepEqual([again.status, again.body, again.sent], [200, first.body, []])
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
  assert.equal(await says(w, '【待主人確認'), 5)
})

test('#8512 同一個編號換了內容不會拿到舊的那張；別的夥伴用同一個編號是自己的一張；沒帶編號照舊每次一張', { skip }, async () => {
  const w = await world()
  await second(w)
  const { id: cid } = await w.ok('room_confirm_request', askBody(w))
  for (const other of [{ summary: '付款 9 萬' }, { kind: 'deploy' }]) {
    const r = await w.call('room_confirm_request', askBody(w, other))
    assert.deepEqual([r.status, r.body], [409, { error: 'id_taken' }])
  }
  assert.notEqual((await w.ok('room_confirm_request', askBody(w, { as_agent: 'p02' }))).id, cid)
  const old = askBody(w, { client_id: undefined })
  assert.notEqual((await w.ok('room_confirm_request', old)).id, (await w.ok('room_confirm_request', old)).id)
  assert.equal(await says(w, '【待主人確認'), 4)
})

test('#8512 執行卡已經開過：開的那一位再跑一次拿得到短碼與現在的狀態；舊版照舊 409；別的夥伴拿不到', { skip }, async () => {
  const w = await world()
  await second(w)
  const { exec: _, ...first } = await w.ok('room_card_request', cardBody(w))
  const want = { ...first, summary: '改首頁標題', repeat: true }
  const once = await snapshot(w.db)
  const again = await w.call('room_card_request', cardBody(w, { summary: '改頁尾' }))
  assert.deepEqual([again.status, again.body, again.sent], [200, want, []])
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
  const old = await w.call('room_card_request', cardBody(w, { again: undefined }))
  assert.deepEqual([old.status, old.body], [409, { error: 'already_requested' }])
  const other = await w.call('room_card_request', cardBody(w, { partner_id: PID2 }))
  assert.ok(other.status === 404 && !JSON.stringify(other.body).includes(first.short), JSON.stringify(other.body))
  await w.db.query("update relay.room_card_requests set expires_at = now() - interval '1 second' where id = $1", [first.id])
  assert.equal((await w.ok('room_card_request', cardBody(w))).status, 'expired')
  await w.db.query("update relay.room_card_requests set expires_at = now() + interval '1 hour' where id = $1", [first.id])
  await w.ok('group_card_submit', post(guest, { room: w.room, id: first.id, submit: true }))
  assert.equal((await w.ok('room_card_request', cardBody(w))).status, 'submitted')
  assert.equal(await says(w, '要用 1 張執行卡'), 1)
})

test('#8512 重跑兩次、退回再套都行；退回後舊的寫法照常能用', { skip }, async () => {
  const w = await world()
  const shape = async () => (await w.db.query(`select (select count(*)::int from information_schema.columns where table_schema = 'relay' and table_name = 'room_confirms' and column_name in ('client_id', 'consumed_client_id')) cols,
    (select string_agg(pronargs::text, ',' order by proname) from pg_proc where proname in ('asn_relay_group_confirm_request', 'asn_relay_group_confirm_status')) args`)).rows[0]
  await w.db.exec(mig)
  assert.deepEqual(await shape(), { cols: 2, args: '6,5' })
  for (let i = 0; i < 2; i++) await w.db.exec(down)
  assert.deepEqual(await shape(), { cols: 0, args: '5,4' })
  const old = await w.rpc('asn_relay_group_confirm_request', { p_node: PC, p_agent: 'p01', p_room: w.room, p_kind: 'spend', p_summary: '付款' })
  assert.equal(old.data.status, 'pending')
  assert.equal((await w.rpc('asn_relay_group_confirm_status', { p_node: PC, p_agent: 'p01', p_id: old.data.id, p_consume: true })).data.status, 'pending')
  await w.db.exec(mig)
  assert.deepEqual(await shape(), { cols: 2, args: '6,5' })
  assert.equal((await w.ok('room_confirm_request', askBody(w))).id, (await w.ok('room_confirm_request', askBody(w))).id)
})
