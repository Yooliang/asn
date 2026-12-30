import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { changedTables, relayWorld, snapshot, withEnv } from './_relay_entry.mjs'
import { browser, guest, id, PC, pc, phone, PID, post, skip, U2, world } from './_retry_world.mjs'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261224120500_room_post_client_id.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const KEY = id(700), OTHER = id(701)
const bells = r => r.sent.filter(x => x.to.endsWith('/broadcast')).length
const linePushes = r => r.sent.filter(x => x.to === 'https://api.line.me/v2/bot/message/push').length
const count = async (w, table) => Number((await w.db.query(`select count(*) n from ${table}`)).rows[0].n)
const says = async (w, body) => (await w.db.query('select seq::int, client_id, client_node, client_reply, reply_to_seq::int, from_member from relay.room_messages where body = $1 order by seq', [body])).rows

const POST_REPLY = 'public.asn_relay_room_post_reply(text, text, text, text, text[], boolean, uuid, bigint, integer, integer'
const LOOKUP = 'public.asn_relay_room_post_lookup(text, text, uuid)'
const fnOf = (sql, head) => {
  const i = sql.indexOf(`create or replace function ${head}(`)
  assert.ok(i >= 0, head)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}

test('#6205 靜態：回覆版發言只多帶鍵與第一次的回應兩個選填參數；權限只給 service_role；回復檔換回上一版並拿掉新增的東西', () => {
  assert.equal(migrationFiles().filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  const prev = fnOf(readMigration('20261222600000_card_wake_limit.sql'), 'public.asn_relay_room_post_reply')
  assert.equal(fnOf(down, 'public.asn_relay_room_post_reply'), prev)
  assert.ok(fnOf(mig, 'public.asn_relay_room_post_reply').includes('p_client_id uuid DEFAULT NULL::uuid, p_reply jsonb DEFAULT NULL::jsonb)'))
  assert.ok(mig.includes(`drop function if exists ${POST_REPLY});`) && down.includes(`drop function if exists ${POST_REPLY}, uuid, jsonb);`))
  for (const [sql, fn] of [[mig, LOOKUP], [mig, `${POST_REPLY}, uuid, jsonb)`], [down, `${POST_REPLY})`]]) {
    assert.ok(sql.includes(`revoke all on function ${fn} from public, anon, authenticated;`), fn)
    assert.ok(sql.includes(`grant execute on function ${fn} to service_role;`), fn)
  }
  assert.ok(down.includes(`drop function if exists ${LOOKUP};`))
  assert.match(mig, /\(room_id, client_node, client_id\) where client_id is not null/)
  assert.doesNotMatch(mig, /create or replace function public\.asn_relay_room_post\(/)
  for (const c of ['client_node', 'client_id', 'client_reply']) assert.ok(down.includes(`drop column if exists ${c};`), c)
  for (const sql of [mig, down]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--/) }
})

test('#6205 受邀者帶鍵點名 AI 連送兩次：只有一則、回第一次的結果；第二次不敲門鈴、不再叫醒、不動卡片', { skip }, async () => {
  const w = await world()
  const req = post(guest, { room: w.room, body: '@p01 再看一次 @沒這個人', client_id: KEY })
  const wakes = await count(w, 'relay.room_wakes')
  const first = await w.call('room_post', req)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.deepEqual([first.body.mentions.length, first.body.unmatched], [1, ['沒這個人']])
  assert.ok(bells(first) > 0, '第一次要敲門鈴')
  assert.equal(await count(w, 'relay.room_wakes'), wakes + 1, '第一次要記一次叫醒')
  const once = await snapshot(w.db)
  const again = await w.call('room_post', req)
  assert.deepEqual([again.status, again.body, again.sent], [200, first.body, []])
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
  assert.equal((await says(w, '@p01 再看一次 @沒這個人')).length, 1)
})

test('#6205 AI 帶鍵回話連送兩次：LINE 只推一次、扣過的卡不再扣', { skip }, async () => {
  const w = await world()
  await w.db.exec(`insert into relay.line_identities(line_user_id, user_id, auth_email) values ('U' || repeat('2', 32), '${U2}', 'line@x.y')`)
  await w.db.exec('update relay.room_members set read_seq = (select max(seq) from relay.room_messages)')
  await w.ok('room_card_use', post(pc, { room: w.room, partner_id: PID, seq: w.asked, kind: 'ask' }))
  const req = post(pc, { room: w.room, as_agent: 'p01', body: '看好了', reply_to: w.asked, client_id: KEY })
  const first = await w.call('room_post', req)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(linePushes(first), 1, '第一次要推 LINE')
  const once = await snapshot(w.db)
  const again = await w.call('room_post', req)
  assert.deepEqual([again.status, again.body, again.sent], [200, first.body, []])
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
  const [m, extra] = await says(w, '看好了')
  assert.deepEqual([extra, m.reply_to_seq, m.client_node], [undefined, w.asked, PC], '引用照樣留著')
  assert.equal(Number((await w.db.query('select ask_cards from relay.ai_cards')).rows[0].ask_cards), 4)
})

test('#6205 常駐層下行開著時，帶鍵的信與發言連送兩次：第一次推下行，第二次不再推；換一個鍵才會再推', { skip }, async (t) => {
  const w = await world()
  withEnv(t, { ASN_LINK_INTERNAL_SECRET: 'x'.repeat(40), ASN_LINK_INTERNAL_URL: 'https://relay.myasn.app/link/internal' })
  await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"link_push": true}'::jsonb`)
  await w.ok('web_sessions_list', post(browser))
  await w.ok('asn_presence', post(browser, { status: 'online', version: '0.4.0' }))
  const pushed = r => r.sent.filter(x => x.to.endsWith('/link/internal')).map(x => JSON.parse(x.body).frame.kind)
  for (const [action, req, kind] of [
    ['room_post', post(guest, { room: w.room, body: '帶鍵發言', client_id: KEY }), 'room'],
    ['send', post(phone, { to_node: PC, to_agent: 'p01', body: '帶鍵寄信', client_id: KEY }), 'mail'],
  ]) {
    const first = await w.call(action, req)
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.ok(pushed(first).includes(kind), `${action} 第一次要推下行：${JSON.stringify(pushed(first))}`)
    const again = await w.call(action, req)
    assert.deepEqual([again.status, again.sent], [200, []], action)
    assert.ok(pushed(await w.call(action, { ...req, body: { ...req.body, client_id: OTHER } })).includes(kind), `${action} 換鍵是新的一則`)
  }
})

test('#6205 兩次幾乎同時到、第一次還沒寫完就查過了：資料庫擋下第二則，一樣回第一次的結果、不敲門鈴', { skip }, async () => {
  const w = await world()
  const real = w.backend.rpc
  let hide = 0
  w.backend.rpc = (fn, args) => fn === 'asn_relay_room_post_lookup' && hide-- > 0 ? Promise.resolve({ data: null, error: null }) : real(fn, args)
  const req = post(pc, { room: w.room, as_agent: 'p01', body: '同時送', client_id: KEY })
  const first = await w.call('room_post', req)
  const once = await snapshot(w.db)
  hide = 1
  const again = await w.call('room_post', req)
  assert.ok(again.rpcs.includes('asn_relay_room_post_reply'), '要真的走到資料庫那一關')
  assert.ok(first.rpcs.includes('asn_relay_line_push_claim'))
  assert.deepEqual(again.rpcs.filter(f => ['asn_relay_line_push_claim', 'asn_relay_touch_active'].includes(f)), [], '重複的不再走推播與活動時間')
  assert.deepEqual([again.status, again.body, again.sent], [200, first.body, []])
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
})

test('#6205 送出之後視窗關了，重送仍回第一次的結果，不會變成「不認得的視窗」', { skip }, async () => {
  const w = await world()
  const req = post(pc, { room: w.room, as_agent: 'p01', body: '說完就關', client_id: KEY })
  const first = await w.call('room_post', req)
  await w.db.exec('delete from relay.roster')
  const again = await w.call('room_post', req)
  assert.deepEqual([again.status, again.body, again.sent], [200, first.body, []])
  assert.equal((await w.call('room_post', post(pc, { room: w.room, as_agent: 'p01', body: '新的一則' }))).status, 403)
})

test('#6205 帶附件：重送回第一次的結果，不會因為附件已經綁過而退 400；第一次沒綁到的由重送補綁', { skip }, async () => {
  const w = await world()
  await w.db.query('update relay.attachments set message_id = null where id = $1', [id(12)])
  const req = post(phone, { room: w.room, body: '附檔', attachment_ids: [id(12)], client_id: KEY })
  const first = await w.call('room_post', req)
  const bound = async () => (await w.db.query('select room_seq::int seq from relay.attachments where id = $1', [id(12)])).rows[0].seq
  assert.equal(await bound(), first.body.seq)
  const again = await w.call('room_post', req)
  assert.deepEqual([again.status, again.body], [200, first.body])
  await w.db.query('update relay.attachments set room_id = null, room_seq = null where id = $1', [id(12)])
  await w.call('room_post', req)
  assert.equal(await bound(), first.body.seq, '補綁到原本那一則')
})

test('#6205 不帶 client_id 的舊用戶端：照舊每次一則、都敲門鈴、不碰新函式也不留鍵', { skip }, async () => {
  const w = await world()
  const req = post(phone, { room: w.room, body: '舊的送法' })
  const [a, b] = [await w.call('room_post', req), await w.call('room_post', req)]
  assert.equal(b.body.seq, a.body.seq + 1)
  assert.ok(bells(a) > 0 && bells(b) === bells(a))
  assert.deepEqual(a.rpcs.filter(f => /room_post_/.test(f)), [])
  const rows = await says(w, '舊的送法')
  assert.deepEqual(rows.map(r => [r.client_id, r.client_node, r.client_reply]), [[null, null, null], [null, null, null]])
})

test('#6205 鍵的範圍：不同的鍵、不同節點、不同群組各算各的；格式不對退 400；發言失敗不占用鍵', { skip }, async () => {
  const w = await world()
  const say = (who, more) => w.call('room_post', post(who, { room: w.room, body: '範圍', client_id: KEY, ...more }))
  const seqs = [(await say(phone)).body.seq, (await say(phone, { client_id: OTHER })).body.seq, (await say(guest)).body.seq]
  assert.equal(new Set(seqs).size, 3)
  const room2 = (await w.ok('group_create', post(phone, { name: '另一個', ai: [] }))).id
  assert.equal((await say(phone, { room: room2 })).status, 200)
  assert.equal((await says(w, '範圍')).length, 4)
  const before = await snapshot(w.db)
  for (const bad of ['abc', '', 7, true, {}]) assert.deepEqual((r => [r.status, r.body])(await say(phone, { client_id: bad })), [400, { error: 'bad_client_id' }])
  assert.deepEqual(changedTables(before, await snapshot(w.db)), [])
  const failed = await say(pc, { as_agent: '沒開的視窗', body: '先失敗' })
  assert.equal(failed.status, 403)
  const ok = await say(pc, { as_agent: 'p01', body: '先失敗' })
  assert.equal(ok.status, 200, '第一次沒寫進去，同一個鍵重試照常送出')
})

test('#6205 新 Edge 對還沒套這支 migration 的後台、以及回復之後：退回一般發言，照樣送得出去', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  const fresh = await relayWorld(w.db)
  const r = await fresh.call('room_post', post(phone, { room: w.room, body: '舊後台', client_id: KEY }))
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.ok(bells(r) > 0)
  const cols = await w.db.query("select column_name from information_schema.columns where table_schema = 'relay' and table_name = 'room_messages' and column_name like 'client%'")
  assert.equal(cols.rows.length, 0)
})

test('#8137 額度用完的那一則，回應斷掉再送：一樣說是誰沒收到；補了卡再送也一樣；不多一則、不敲門鈴、不動卡片', { skip }, async () => {
  const w = await world()
  const real = w.backend.rpc
  let hide = 0
  w.backend.rpc = (fn, args) => fn === 'asn_relay_room_post_lookup' && hide-- > 0 ? Promise.resolve({ data: null, error: null }) : real(fn, args)
  const ask = body => post(guest, { room: w.room, body, client_id: KEY })
  await w.db.exec('update relay.ai_cards set ask_cards = 0, exec_cards = 0')
  const first = await w.call('room_post', ask('@p01 沒額度了'))
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.out_of_cards?.length, 1, JSON.stringify(first.body))
  assert.doesNotMatch(JSON.stringify(first.body.out_of_cards), new RegExp(PC), '名字不帶設備代號')
  for (const [how, set] of [['先查到', () => {}], ['同時到', () => { hide = 1 }], ['主人補了卡', () => w.db.exec('update relay.ai_cards set ask_cards = 5')]]) {
    await set()
    const before = await snapshot(w.db)
    const again = await w.call('room_post', ask('@p01 沒額度了'))
    assert.deepEqual([again.status, again.body, again.sent], [200, first.body, []], how)
    assert.deepEqual(changedTables(before, await snapshot(w.db)), [], how)
  }
  assert.equal((await says(w, '@p01 沒額度了')).length, 1)
})

test('#8137 自己點自己的、AI 發話：再送的回應沒有多欄位；別的節點拿同一個編號查不到', { skip }, async () => {
  const w = await world()
  await w.db.exec('update relay.ai_cards set ask_cards = 0, exec_cards = 0')
  for (const [who, body] of [[phone, { body: '@p01 主人問' }], [pc, { as_agent: 'p01', body: '我來回' }]]) {
    const req = post(who, { room: w.room, client_id: KEY, ...body })
    const [first, again] = [await w.call('room_post', req), await w.call('room_post', req)]
    assert.deepEqual([again.status, again.body, 'out_of_cards' in again.body], [200, first.body, false])
  }
  await w.ok('room_post', post(guest, { room: w.room, body: '@p01 只有我知道', client_id: OTHER }))
  assert.equal((await w.db.query('select public.asn_relay_room_post_lookup($1, $2, $3) r', [PC, w.room, OTHER])).rows[0].r, null)
})

test('#8137 回復檔換回上一版、再套兩次也行；沒套之前再送照樣回送出，只是不多字；只給後台呼叫', { skip }, async () => {
  const M = '20261224496000_room_post_lookup_missed.sql'
  const up = readMigration(M), back = readMigration(`../rollback/${M.replace('.sql', '_down.sql')}`)
  assert.equal(fnOf(back, 'public.asn_relay_room_post_lookup'), fnOf(mig, 'public.asn_relay_room_post_lookup'))
  for (const sql of [up, back]) assert.doesNotMatch(sql, /--/)
  const w = await world()
  await w.db.exec('update relay.ai_cards set ask_cards = 0, exec_cards = 0')
  await w.db.exec(back)
  const req = post(guest, { room: w.room, body: '@p01 舊庫', client_id: KEY })
  const { out_of_cards, ...rest } = (await w.call('room_post', req)).body
  assert.equal(out_of_cards.length, 1)
  assert.deepEqual((await w.call('room_post', req)).body, rest)
  await w.db.exec(up)
  await w.db.exec(up)
  assert.deepEqual((await w.call('room_post', req)).body, { ...rest, out_of_cards })
  for (const [who, ok] of [['anon', false], ['authenticated', false], ['service_role', true]]) {
    assert.equal((await w.db.query(`select has_function_privilege('${who}', '${LOOKUP}', 'execute') ok`)).rows[0].ok, ok, who)
  }
})
