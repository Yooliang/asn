import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { guest, id, PC, pc, PHN, phone, PID, post, get, skip, U1, U2, world } from './_retry_world.mjs'
import { migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

closeAtEnd()
const HOUR = '20261228682000_card_wake_hour.sql', UNREAD = '20261228682100_own_post_unread.sql', NEWS = '20261229140000_link_news.sql', FROM_PERM = '20261231045500_from_perm_drop_6952.sql'
const mig = f => readMigration(f), down = f => readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`)
const FNS = ['relay.room_wake_filter', 'public.asn_relay_room_post', 'public.asn_relay_group_read']
const AI = `${PC}~p01`, ME = `~u:${U1}`

const shape = async db => (await db.query(`select p.oid::regprocedure::text fn, pg_get_functiondef(p.oid) def, p.proacl::text acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname || '.' || p.proname = any($1) order by 1`, [FNS])).rows
const setCards = (w, ask, exec) => w.db.query('update relay.ai_cards set ask_cards = $1, exec_cards = $2 where user_id = $3', [ask, exec, U2])
const say = (w, who, body, more = {}) => w.ok('room_post', post(who, { room: w.room, body, ...more }))
const seen = async (w, seq) => (await w.ok('room_read', get(pc, { room: w.room, as_agent: 'p01', since: String(seq - 1), limit: '1' }))).messages[0]
const markRead = w => w.ok('room_read', get(pc, { room: w.room, as_agent: 'p01' }))
const readAt = async (w, member) => Number((await w.db.query('select read_seq from relay.room_members where room_id = $1 and member = $2', [w.room, member])).rows[0].read_seq)
const unreadOf = async (w, who, member) => (await w.ok('room_list', get(who))).rooms.find(r => r.id === w.room).mine.find(m => m.member === member).unread
const later = (w, span) => w.db.exec(`update relay.room_wakes set at = at - interval '${span}'; update relay.room_card_log set at = at - interval '${span}'`)

test('#8682 更新檔：檔號不撞、權限不變、能重跑；回復檔換回上一版', { skip }, async () => {
  for (const f of [HOUR, UNREAD]) {
    assert.equal(migrationFiles().filter(x => x.startsWith(f.slice(0, 14))).length, 1)
    for (const sql of [mig(f), down(f)]) { assert.match(sql, /^begin;$/m); assert.match(sql, /^commit;$/m); assert.doesNotMatch(sql, /--|\bdelete\b/) }
  }
  const w = await world()
  const now = await shape(w.db)
  for (const f of [HOUR, UNREAD, HOUR, UNREAD, NEWS, FROM_PERM]) await w.db.exec(runnable(mig(f)))
  assert.deepEqual(await shape(w.db), now)
  for (const f of [HOUR, UNREAD]) await w.db.exec(runnable(down(f)))
  const old = await shape(w.db)
  assert.deepEqual(old.map(x => [x.fn, x.acl]), now.map(x => [x.fn, x.acl]))
  assert.ok(old.every((x, i) => x.def !== now[i].def))
  for (const f of [HOUR, UNREAD, NEWS, FROM_PERM]) await w.db.exec(runnable(mig(f)))
  assert.deepEqual(await shape(w.db), now)
})

test('#8682 用最後一張詢問卡問：AI 讀到 1 張，照提示再扣一次也不會多扣；下一則真的沒卡才讀到 0', { skip }, async () => {
  const w = await world()
  await setCards(w, 1, 0)
  const paid = await say(w, guest, '@p01 明天幾點開會')
  const m = await seen(w, paid.seq)
  assert.deepEqual([m.for_me, m.card_state, m.from_ask_cards, m.from_exec_cards], [true, 'ask', 1, 0])
  assert.deepEqual(await w.ok('room_card_use', post(pc, { room: w.room, partner_id: PID, seq: paid.seq, kind: 'ask' })), { remaining: 0, repeat: true })
  assert.equal(Number((await w.db.query('select ask_cards from relay.ai_cards')).rows[0].ask_cards), 0)
  const brief = (await w.ok('room_read', get(pc, { room: w.room, as_agent: 'p01', since: String(paid.seq - 1), brief: '1' }))).messages[0]
  assert.equal(brief.from_ask_cards, 1)
  const own = await w.ok('room_read', get(guest, { room: w.room, since: '0' }))
  assert.equal(own.my_cards[0].ask, 0, '本人看到的是扣完的')
  assert.ok(own.messages.every(x => !('from_ask_cards' in x) && !('card_state' in x)), '真人讀不到這兩欄')
  await setCards(w, 0, 2)
  const short = await seen(w, (await say(w, guest, '@p01 再問一題')).seq)
  assert.deepEqual([short.for_me, short.card_state, short.from_ask_cards, short.from_exec_cards], [true, 'short', 0, 2])
})

test('#8682 一台電腦一次讀全部成員的那條路也算回去；改扣執行卡、詢問卡退回之後不多算', { skip }, async () => {
  const w = await world()
  await w.db.exec(`update relay.tenants set features = coalesce(features, '{}'::jsonb) || '{"dm_rooms": true}'::jsonb`)
  await setCards(w, 1, 2)
  const { seq } = await say(w, guest, '@p01 幫我看')
  const node = await w.ok('room_read', post(pc, { room: w.room, since: seq - 1, limit: 5, by_node: true }))
  assert.deepEqual([node.views.length, node.messages[0].from_ask_cards], [1, 1])
  await w.ok('room_card_use', post(pc, { room: w.room, partner_id: PID, seq, kind: 'exec' }))
  const m = await seen(w, seq)
  assert.deepEqual([m.card_state, m.from_ask_cards, m.from_exec_cards], ['exec', 1, 1])
})

const wakeTimes = async (w, n) => { const out = []; for (let i = 0; i < n; i++) out.push((await seen(w, (await say(w, guest, `@p01 第 ${i} 件`)).seq)).for_me); return out }
test('#8682 詢問 0、執行 3：一小時內叫三次就先停，過了一小時又叫得醒；舊版永遠叫不動', { skip }, async () => {
  const w = await world()
  await setCards(w, 0, 3)
  assert.deepEqual(await wakeTimes(w, 5), [true, true, true, false, false], '安全網還在')
  await later(w, '59 minutes')
  assert.deepEqual(await wakeTimes(w, 1), [false], '還沒過一小時')
  await later(w, '2 minutes')
  assert.deepEqual(await wakeTimes(w, 4), [true, true, true, false])
  const more = await w.rpc('asn_relay_group_card_grant', { p_user: U1, p_node: PHN, p_room: w.room, p_member: `~u:${U2}`, p_ai_partner: PID, p_kind: 'exec', p_count: 1, p_max: 50, p_set: false, p_ask_default: 10, p_exec_default: 3 })
  assert.equal(more.data.remaining, 4)
  assert.deepEqual(await wakeTimes(w, 5), [true, true, true, true, false], '主人補卡就照新張數重新算，不用等')
  await w.db.exec(runnable(down(HOUR)))
  await later(w, '3 days')
  assert.deepEqual(await wakeTimes(w, 1), [false], '回到舊版就紅')
})

const seat = n => [PC, n].join('~')
async function crowd(w) {
  const names = Array.from({ length: 9 }, (_, i) => `q0${i + 1}`)
  for (const [i, n] of names.entries()) await w.db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name) select 'p_${String(i + 1).padStart(20, '2')}', tenant_id, id, '${n}' from relay.nodes where id = '${PC}';
    insert into relay.roster(node, name, engine, seen_at, partner_id) values ('${PC}', '${n}', 'claude', now(), 'p_${String(i + 1).padStart(20, '2')}');`)
  await w.ok('group_ai_add', post(phone, { room: w.room, keys: names.map(seat) }))
  return names
}
const stored = async (w, seq) => (await w.db.query('select mentions from relay.room_messages where room_id = $1 and seq = $2', [w.room, seq])).rows[0].mentions
const at = list => list.map(n => `@${n}`).join(' ')

test('#8682 回覆某人又點滿 8 位：被回覆的先算一位，擠掉的寫進 over_limit，重送回同一份', { skip }, async () => {
  const w = await world()
  const names = await crowd(w)
  const done = await say(w, pc, '我做完了', { from_agent: 'q09' })
  for (const who of [phone, guest]) {
    const req = { reply_to: done.seq, client_id: id(who === phone ? 801 : 802) }
    const r = await say(w, who, `${at(names.slice(0, 8))} 大家看一下`, req)
    assert.equal(r.over_limit.length, 1)
    assert.match(r.over_limit[0], /^q08/)
    assert.deepEqual([r.mentions.length, await stored(w, r.seq)], [7, [...names.slice(0, 7), 'q09'].map(seat)])
    assert.deepEqual((await say(w, who, `${at(names.slice(0, 8))} 大家看一下`, req)).over_limit, r.over_limit)
  }
  const last = await say(w, phone, at([...names.slice(0, 8), 'q09']), { reply_to: done.seq })
  assert.match(last.over_limit.join(), /^q08/, '被回覆的那位自己也被點名、排在第九：照樣留著')
  assert.ok(last.mentions.includes(seat('q09')) && last.mentions.length === 8)
})

test('#8682 沒有擠掉人就不多寫：點 7 位加回覆、回覆的就在 8 位裡、回覆自己、回覆系統訊息', { skip }, async () => {
  const w = await world()
  const names = await crowd(w)
  const done = await say(w, pc, '我做完了', { from_agent: 'q01' })
  const mine = await say(w, phone, '大家早')
  const sys = Number((await w.db.query(`select relay.group_system_msg($1, $2, '有人加入') s`, [w.room, seat('q09')])).rows[0].s)
  for (const [list, reply_to] of [[names.slice(1, 8), done.seq], [names.slice(0, 8), done.seq], [names.slice(0, 8), mine.seq], [names.slice(0, 8), sys]]) {
    const r = await say(w, phone, at(list), { reply_to })
    assert.equal('over_limit' in r, false)
    assert.equal((await stored(w, r.seq)).length, 8)
  }
})

test('#8682 讀完後才進來的點名，AI 自己發言之後仍是未讀、讀得到；舊版會變已讀', { skip }, async () => {
  const w = await world()
  await markRead(w)
  const ask = await say(w, guest, '@p01 先不要刪')
  const own = await say(w, pc, '我準備動手', { from_agent: 'p01' })
  assert.equal(await unreadOf(w, pc, AI), 1, '自己那一則不算未讀')
  const seenBy = (await w.ok('room_read', get(guest, { room: w.room, since: '0' }))).messages.find(m => m.seq === ask.seq)
  assert.ok(seenBy.unread_by.some(n => n.startsWith('p01')), '發問的人看到還沒讀')
  const next = (await markRead(w)).messages
  assert.deepEqual(next.map(m => [m.seq, m.for_me]), [[ask.seq, true], [own.seq, false]])
  const again = await say(w, pc, '收到', { from_agent: 'p01' })
  assert.equal(await readAt(w, AI), again.seq, '都讀過了，發言照樣往前')
  await w.db.exec(runnable(down(UNREAD)))
  const lost = await say(w, guest, '@p01 又一件')
  await say(w, pc, '好', { from_agent: 'p01' })
  assert.ok(await readAt(w, AI) > lost.seq, '回到舊版就紅')
})

test('#8682 真人發言也不把別人的未讀變已讀；系統訊息不擋、自己連發不算未讀', { skip }, async () => {
  const w = await world()
  await w.ok('room_read', get(phone, { room: w.room }))
  await w.db.query(`select relay.group_system_msg($1, '~system', '有人加入')`, [w.room])
  const a = await say(w, phone, '大家早')
  const b = await say(w, phone, '今天開會')
  assert.deepEqual([await readAt(w, ME), await unreadOf(w, phone, ME)], [b.seq, 0])
  assert.ok(b.seq > a.seq)
  const other = await say(w, guest, '我會晚到')
  await say(w, phone, '好')
  assert.deepEqual([await readAt(w, ME), await unreadOf(w, phone, ME)], [other.seq - 1, 1])
  await w.ok('room_read', get(phone, { room: w.room, since: String(other.seq - 1), limit: '1', mark: '1' }))
  const last = await say(w, phone, '那開始吧')
  assert.equal(await readAt(w, ME), last.seq, '中間只剩自己的發言，照樣往前')
})

test('#8682 電腦版的 AI 從來不回報已讀：發言照舊推到自己那一則；換到別台也一樣', { skip }, async () => {
  const w = await world()
  await seen(w, w.asked)
  const own = await say(w, pc, '看好了', { from_agent: 'p01' })
  assert.equal(await readAt(w, AI), own.seq, '帶位置讀不算標已讀')
  assert.deepEqual((await markRead(w)).messages, [])
  const ask = await say(w, guest, '@p01 又來一件')
  await say(w, pc, '等等', { from_agent: 'p01' })
  assert.equal(await readAt(w, AI), ask.seq - 1, '標過已讀的電腦，那次沒有新訊息也算標過')
  await w.db.query(`update relay.room_members set read_by_node = 'old1a1' where room_id = $1 and member = $2`, [w.room, AI])
  await say(w, guest, '@p01 再一件')
  const moved = await say(w, pc, '做好了', { from_agent: 'p01' })
  assert.equal(await readAt(w, AI), moved.seq)
})
