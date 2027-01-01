import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { sha } from './_relay_entry.mjs'
import { NEW, PC, get, guest, phone, post, skip, world } from './_retry_world.mjs'
import { readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261227610000_room_same_name_no.sql'
const up = runnable(readMigration(F)), down = runnable(readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`))
const U3 = '33333333-3333-4333-8333-333333333333', T3 = 'aaaaaaaa-0000-4000-8000-000000000003', P2 = 'p_' + '2'.repeat(20)
const wakes = keys => JSON.stringify(keys.map((k, i) => ({ m: `${k}~p01`, rank: i + 1, hold: false })))
const third = { as: 'key-g3', user: U3 }

async function twins(two = true) {
  const w = await world()
  await w.db.exec(`insert into auth.users(id, email) values ('${U3}', 'c@x.y'); insert into relay.tenants(id, owner_user, owner_name) values ('${T3}', '${U3}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at, created_via) values ('gst7e8', '小美的平板', '${sha('key-g3')}', 'bell-g3', 'member', '${T3}', '${U3}', 'active', '平板', 'android', now(), 'login-device');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P2}', 'aaaaaaaa-0000-4000-8000-000000000001', '${NEW}', 'p01');
    insert into relay.roster(node, name, engine, seen_at, partner_id) values ('${NEW}', 'p01', 'claude', now(), '${P2}');`)
  const join = async who => w.ok('group_invite_accept', post(who, { code: (await w.ok('group_invite_create', post(phone, { kind: 'room', room: w.room, consent: true, ask_cards: 5, exec_cards: 2 }))).code }))
  if (two) {
    await w.ok('group_ai_add', post(phone, { room: w.room, keys: [`${NEW}~p01`] }))
    await join(third)
  }
  const members = async who => (await w.ok('room_list', get(who))).rooms.find(r => r.id === w.room).members
  const labels = async who => (await members(who)).map(m => m.display_label)
  const say = (who, body, more = {}) => w.ok('room_post', post(who, { room: w.room, body, ...more }))
  const said = async who => Object.fromEntries((await w.ok('room_read', get(who, { room: w.room, since: '0' }))).messages.filter(m => m.from_kind !== 'system').map(m => [m.body, m]))
  return { ...w, join, members, labels, say, said }
}

test('#8514 同名的兩位各有自己的名字：真人加（2），同一位主人的夥伴加 #2，設備名分得開就不加', { skip }, async () => {
  const w = await twins()
  assert.deepEqual(await w.labels(guest), ['p01（小明）', '小明', '小美', 'p01#2（小明）', '小美（2）'])
  assert.deepEqual(await w.labels(third), ['p01（小明）', '小明', '小美', 'p01#2（小明）', '小美（2）'], '誰看都一樣，第二位自己也看到（2）')
  assert.deepEqual(await w.labels(phone), ['p01（工作機）', '小明', '小美', 'p01（新電腦）', '小美（2）'])
  const old = (await w.members(guest)).map(m => [m.name, m.label])
  assert.deepEqual(old, [['p01', 'p01（小明）'], ['小明', '小明'], ['小美', '小美'], ['p01', 'p01（小明）'], ['小美', '小美']], '舊版讀的欄位不變')
  await w.db.exec(`update relay.nodes set name = '工作機' where id = '${NEW}'`)
  assert.deepEqual((await w.labels(phone)).filter(l => l.startsWith('p01')), ['p01（工作機）', 'p01#2（工作機）'])
})

test('#8514 點誰就叫到誰；可用額度、已讀、引用寫的都是那個名字', { skip }, async () => {
  const w = await twins()
  const keys = Object.fromEntries((await w.members(guest)).map(m => [m.display_label, m.key]))
  for (const label of ['p01（小明）', 'p01#2（小明）', '小美（2）']) {
    const r = await w.say(guest, `@${label} 在嗎`)
    assert.deepEqual([r.mentions, r.unmatched ?? []], [[keys[label]], []], label)
  }
  assert.equal(new Set(Object.values(keys)).size, 5)
  const both = await w.members(phone)
  for (const label of ['小美', '小美（2）']) assert.deepEqual((await w.say(phone, `@${label} 在嗎`)).mentions, [both.find(m => m.display_label === label).key], label)
  assert.deepEqual((await w.say(guest, '@p01 在嗎')).unmatched, ['p01'], '兩位都叫 p01，只打 p01 叫不到人')
  const cards = (await w.ok('room_read', get(guest, { room: w.room }))).my_cards
  assert.deepEqual(cards.map(c => c.ai).sort(), [keys['p01（小明）'], keys['p01#2（小明）']].sort())
  const first = await w.say(third, '（第二位）收到')
  await w.say(phone, '好', { reply_to: first.seq })
  const got = await w.said(phone)
  assert.equal(got['好'].reply_to.from_display_label, '小美（2）')
  assert.deepEqual([...got['好'].read_by, ...got['好'].unread_by].filter(l => l.startsWith('小美')).sort(), ['小美', '小美（2）'])
})

test('#8514 訊息底下「誰會回」的標籤也分得出是哪一位', { skip }, async () => {
  const w = await twins()
  await w.say(phone, '兩位都看一下')
  await w.db.exec(`update relay.room_messages set wake_info = '${wakes([PC, NEW])}' where room_id = '${w.room}' and body = '兩位都看一下'`)
  const tags = async who => (await w.said(who))['兩位都看一下'].wake_info.map(t => t.label)
  assert.deepEqual([await tags(guest), await tags(phone)], [['p01（小明）', 'p01#2（小明）'], ['p01（工作機）', 'p01（新電腦）']])
  await w.ok('group_ai_remove', post(phone, { room: w.room, key: `${NEW}~p01` }))
  assert.deepEqual([await tags(guest), await tags(phone)], [['p01（小明）'], ['p01']])
})

test('#8514 第一位離開後，第二位照樣是（2），舊訊息還分得出是誰；叫（2）不會叫到第一位', { skip }, async () => {
  const w = await twins()
  await w.say(guest, '（第一位）我請假'); await w.say(third, '（第二位）收到')
  await w.ok('group_leave', post(guest, { room: w.room })); await w.say(third, '（第二位）那我來做')
  const got = await w.said(phone)
  assert.deepEqual(['（第一位）我請假', '（第二位）收到', '（第二位）那我來做'].map(b => got[b].from_display_label), ['小美', '小美（2）', '小美（2）'])
  assert.deepEqual((await w.labels(phone)).filter(l => l.startsWith('小美')), ['小美（2）'])
  await w.db.exec(`update relay.room_members set display_name = null where room_id = '${w.room}' and member like '~u:%'`)
  assert.deepEqual((await w.labels(phone)).filter(l => l.startsWith('小美')), ['小美（2）'], '舊資料沒記名字、從帳號查的也一樣')
  await w.join(guest)
  assert.deepEqual((await w.labels(phone)).filter(l => l.startsWith('小美')).sort(), ['小美', '小美（2）'], '第一位回來還是原本的名字')
  assert.equal((await w.said(phone))['（第二位）收到'].from_display_label, '小美（2）')
  const back = (await w.members(phone)).find(m => m.display_label === '小美').key
  assert.deepEqual((await w.say(phone, '@小美 歡迎回來')).mentions, [back], '名單上排在後面也叫得到')
  await w.ok('group_leave', post(third, { room: w.room }))
  const late = await w.say(phone, '@小美（2） 還在嗎')
  assert.deepEqual([late.mentions, late.unmatched], [[], ['小美（2）']], '已經離開的編號不改叫別人')
  await w.ok('group_ai_remove', post(phone, { room: w.room, key: `${PC}~p01` }))
  assert.deepEqual((await w.labels(guest)).filter(l => l.startsWith('p01')), ['p01#2（小明）'], '夥伴也一樣')
})

test('#8514 沒有同名時跟原本一字不差；更新檔可以重跑、可以退回', { skip }, async () => {
  const w = await twins(false)
  const all = async () => (await w.db.query(`select t, relay.room_members_view('${w.room}', t) as v, relay.receipt_members('${w.room}', t, r.tenant_id) as m, relay.wake_view('${w.room}', '${wakes([PC])}'::jsonb, t, r.tenant_id) as w from relay.rooms r, unnest(array(select id from relay.tenants)) t where r.id = '${w.room}' order by t`)).rows
  const now = await all()
  const strip = rows => rows.map(r => ({ ...r, v: r.v?.map(({ room_perm, ...m }) => m) }))
  assert.ok(now.every(r => r.v.every(m => !('room_perm' in m))), '最新版不再帶 room_perm')
  await w.db.exec(down)
  assert.deepEqual(strip(await all()), strip(now))
  await w.db.exec(down); await w.db.exec(up); await w.db.exec(up)
  assert.deepEqual(strip(await all()), strip(now))
  assert.deepEqual(await w.labels(guest), ['p01（小明）', '小明', '小美'])
})

test('#8514 新函式不開放給用戶端直接叫', { skip }, async () => {
  const { db } = await world()
  const rows = (await db.query(`select p.proname, has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') as open
    from pg_proc p where p.pronamespace = 'relay'::regnamespace and p.proname in ('room_label_base', 'room_label_numbered', 'room_label_no', 'room_display_label', 'room_members_first_joined')`)).rows
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.filter(r => r.open), [])
})
