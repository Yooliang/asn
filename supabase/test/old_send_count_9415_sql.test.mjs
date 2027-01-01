import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readMigration } from '../tools/schema-lib.mjs'
import { compatWorlds } from './_dm_world.mjs'
import { one, all, U1, PHN, PC, W1, W2, P1, P2 } from './_dm_fixture.mjs'
import fs from 'node:fs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const F = '20261231941500_old_send_count.sql'
const mig = readMigration(F)
const down = fs.readFileSync(new URL(`../rollback/${F.replace('.sql', '_down.sql')}`, import.meta.url), 'utf8')
const rows = db => all(db, 'select node, sender, version, route, n from relay.old_send_daily order by node, sender, route')
const settled = () => new Promise(r => setTimeout(r, 30))
const tally = async db => { await settled(); return rows(db) }
const sent = r => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id }
const quiet = async f => {
  const was = console.error, said = []
  console.error = (...a) => said.push(a.map(String).join(' '))
  try { return [await f(), said] } finally { console.error = was }
}

test('#9415 靜態：版本號沒撞；在交易裡；沒有註釋；表和函式只給後台角色', () => {
  assert.equal(fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(f => f.startsWith(F.slice(0, 15))).length, 1)
  for (const sql of [mig, down]) {
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--|\/\*/)
  }
  assert.doesNotMatch(mig, /\bbody\b[^_]/, '不碰內文')
})

test('#9415 舊格式寄進房間記一筆：寄件夥伴、版本、走房間；同一天同一位加一', { skip }, async () => {
  const w = await world()
  await w.db.exec(`insert into relay.asn_presence(node, window_name, version, status, kind) values ('${W1}', 'p01', '0.5.3', 'online', null)`)
  sent(await w.ai1.send(W2, 'p02', '第一封'))
  sent(await w.ai1.send(W2, 'p02', '第二封'))
  sent(await w.ai2.send(W1, 'p01', '回你'))
  assert.deepEqual(await tally(w.db), [
    { node: W1, sender: `p:${P1}`, version: '0.5.3', route: 'room', n: 2 },
    { node: W2, sender: `p:${P2}`, version: '', route: 'room', n: 1 },
  ])
})

test('#9415 開關沒開、找不到視窗、本人畫面沒簽章：各記各的路', { skip }, async () => {
  const off = await world({ on: false })
  sent(await off.ai1.send(W2, 'p02', '開關沒開'))
  assert.deepEqual((await tally(off.db)).map(r => [r.route, r.n]), [['flag_off', 1]])
  const w = await world()
  sent(await w.ai1.send(W2, 'nobody', '沒有這個視窗'))
  sent(await w.e.call(PHN, null, 'send', { to_node: W1, to_agent: 'p01', from_agent: '手機畫面', body: '沒簽章' }))
  assert.deepEqual((await tally(w.db)).map(r => [r.node, r.route, r.n]), [[PHN, 'unsigned', 1], [W1, 'no_window', 1]])
  assert.equal((await tally(w.db))[0].sender, `u:${U1}`)
})

test('#9415 本人簽了章寄給找不到的視窗：算找不到視窗，不算寄給自己', { skip }, async () => {
  const w = await world()
  sent(await w.pc.send(W2, 'nobody', '本人寄的'))
  assert.deepEqual((await tally(w.db)).map(r => [r.node, r.sender, r.route]), [[PC, `u:${U1}`, 'no_window']])
})

test('#9415 新格式、開房間、系統通知、重送都不算', { skip }, async () => {
  const w = await world()
  const { room } = await w.ok(w.e.call(PHN, U1, 'pair_open', { partner_id: P1 }))
  await w.ok(w.e.call(PC, U1, 'room_post', { room, body: '新版寄的' }))
  await w.ok(w.e.call(W1, null, 'room_post', { room, as_agent: 'p01', body: '新版回', reply_to_seq: 1 }))
  const alias = await one(w.db, 'select public.asn_person_alias($1)', [U1])
  await w.rpc('asn_relay_send', { p_from_node: W1, p_from_agent: 'p01', p_to_node: alias, p_to_agent: null, p_body: '後台自己寫的通知', p_reply_to: null, p_expects_reply: false, p_signed_user: null, p_as_person: false })
  assert.deepEqual(await tally(w.db), [])
  const client_id = '0b7c2f4e-1111-4222-8333-944455556666'
  const first = sent(await w.ai1.send(W2, 'p02', '帶編號', { client_id }))
  assert.equal(sent(await w.ai1.send(W2, 'p02', '帶編號', { client_id })), first)
  assert.deepEqual((await tally(w.db)).map(r => [r.route, r.n]), [['room', 1]])
})

test('#9415 記數失敗：信照寄，錯誤寫進記錄', { skip }, async () => {
  const w = await world()
  await w.db.exec('drop function public.asn_relay_old_send_count(text, uuid)')
  const [r, said] = await quiet(async () => { const got = await w.ai1.send(W2, 'p02', '記不下來也要寄到'); await settled(); return got })
  sent(r)
  assert.ok(said.some(l => l.startsWith('old_send_count')), said.join('\n'))
  assert.ok((await w.w2.pull()).some(m => m.body === '記不下來也要寄到'))
})

test('#9415 查詢：每天幾封、各條路、還在用的夥伴，佔全部寄信多少', { skip }, async () => {
  const w = await world()
  sent(await w.ai1.send(W2, 'p02', '舊一'))
  sent(await w.ai1.send(W2, 'nobody', '舊二'))
  const { room } = await w.ok(w.e.call(PHN, U1, 'pair_open', { partner_id: P1 }))
  for (const body of ['新一', '新二']) await w.ok(w.e.call(PC, U1, 'room_post', { room, body }))
  const r = await w.rpc('asn_relay_old_send_report', { p_days: 7 })
  assert.equal(r.days.length, 1)
  const [d] = r.days
  assert.deepEqual([d.old, d.routes, d.new, Number(d.old_share)], [2, { room: 1, no_window: 1 }, 2, 0.5])
  assert.deepEqual(r.senders.map(s => [s.node, s.sender, s.n, s.routes]), [[W1, `p:${P1}`, 2, { room: 1, no_window: 1 }]])
  assert.deepEqual(await w.rpc('asn_relay_old_send_report', { p_days: 1 }), r)
  const fresh = async () => (await w.rpc('asn_relay_old_send_report', { p_days: 7 })).days[0].new
  await w.db.exec("update relay.room_messages set from_kind = 'system' where body = '新一'")
  assert.equal(await fresh(), 1, '系統訊息不算寄信')
  await w.db.exec("update relay.room_messages set is_seed = true where body = '新二'")
  assert.equal(await fresh(), 0, '升級複製的開頭不算寄信')
})

test('#9415 查詢：開始記之後某天沒有舊格式，那天照樣列出，比例是 0', { skip }, async () => {
  const w = await world()
  sent(await w.ai1.send(W2, 'p02', '昨天的舊格式'))
  await settled()
  await w.db.exec("update relay.old_send_daily set day = day - 1; update relay.room_messages set at = at - interval '1 day'")
  const { room } = await w.ok(w.e.call(PHN, U1, 'pair_open', { partner_id: P1 }))
  await w.ok(w.e.call(PC, U1, 'room_post', { room, body: '今天只有新格式' }))
  const { days } = await w.rpc('asn_relay_old_send_report', { p_days: 7 })
  assert.deepEqual(days.map(d => [d.old, d.new, Number(d.old_share)]), [[1, 0, 1], [0, 1, 0]])
  assert.deepEqual(days[1].routes, {})
})

test('#9415 一般角色讀不到；回復後表和函式都拿掉，重套一樣', { skip }, async () => {
  const w = await world()
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await one(w.db, `select has_table_privilege('${role}', 'relay.old_send_daily', 'select')`), false)
    for (const fn of ['public.asn_relay_old_send_count(text, uuid)', 'public.asn_relay_old_send_report(integer)']) {
      assert.equal(await one(w.db, `select has_function_privilege('${role}', '${fn}', 'execute')`), false, `${role} ${fn}`)
    }
  }
  sent(await w.ai1.send(W2, 'p02', '先記一筆'))
  await w.db.exec(down)
  assert.equal(await one(w.db, "select to_regclass('relay.old_send_daily') is null"), true)
  assert.equal(await one(w.db, "select to_regprocedure('public.asn_relay_old_send_count(text, uuid)') is null"), true)
  sent(await w.ai1.send(W2, 'p02', '回復後照寄'))
  await w.db.exec(mig)
  await w.db.exec(mig)
  sent(await w.ai1.send(W2, 'p02', '重套後'))
  assert.deepEqual((await tally(w.db)).map(r => [r.route, r.n]), [['room', 1]])
})

test('#9415 寄給自己同一個視窗：算同一個身分', { skip }, async () => {
  const w = await world()
  const r = await w.ai1.send(W1, 'p01', '寄給自己')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual((await tally(w.db)).map(x => [x.sender, x.route]), [[`p:${P1}`, 'same']])
})
