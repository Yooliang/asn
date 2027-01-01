import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { one, U1, PHN, W1, W2, AI1, AI2 } from './_dm_fixture.mjs'
import { compatWorlds } from './_dm_world.mjs'

closeAtEnd()
const { skip, world } = await compatWorlds()
const TIPS = { tips: 1 }

async function talk() {
  const w = await world()
  await w.db.exec(`update relay.partners set engine = 'claude'; update relay.roster set status = 'busy' where name = 'p01'; update relay.roster set status = 'idle' where name = 'p02'`)
  const send = async (body, x = {}) => (await w.ok(w.ai1.send(W2, 'p02', body, x))).id
  const read = (room, node = W2, x = TIPS) => w.ok(w.e.call(node, null, 'room_read', { room, since: 0, by_node: true, ...x }))
  const kept = () => one(w.db, 'select count(*)::int from relay.mail_tips')
  const roomOf = id => one(w.db, 'select room_id from relay.dm_legacy_ids where legacy_id = $1', [id])
  return { ...w, send, read, kept, roomOf }
}
const all = (out, id) => {
  const shared = new Map(out.messages.map(m => [m.seq, m]))
  return out.views.find(v => v.id === id).messages.map(m => ({ ...shared.get(m.seq), ...m }))
}

test('#1917 兩人對話：後台收下就記，照節點讀和舊信箱拿到同一份', { skip }, async () => {
  const w = await talk()
  const id = await w.send('早安')
  assert.equal(await w.stored(), 0, '信只在對話裡，不在舊的信件表')
  assert.equal(await w.kept(), 1, '還沒有人來拿就記好了')
  const [m] = all(await w.read(await w.roomOf(id)), AI2)
  assert.deepEqual(m.tips.status.map(s => [s.who, s.name, s.state]), [['from', 'p01', 'busy'], ['self', undefined, 'idle']])
  const old = (await w.ok(w.e.call(W2, null, 'inbox&tips=1'))).messages
  assert.deepEqual(old.map(x => [x.id, x.tips]), [[id, m.tips]])
  assert.deepEqual((await w.ok(w.e.call(W2, null, 'inbox&agent=p02&tips=1'))).messages[0].tips, m.tips)
})

test('#1917 兩人對話：沒說要就一個字都不多；寄的那一邊拿不到收的那份', { skip }, async () => {
  const w = await talk()
  const room = await w.roomOf(await w.send('早安'))
  assert.doesNotMatch(JSON.stringify(await w.read(room, W2, {})), /tips/)
  assert.doesNotMatch(JSON.stringify(await w.read(room, W1)), /tips/)
  assert.deepEqual(await one(w.db, `select public.asn_relay_node_tips('${W1}', $1, '{"${AI2}":[1]}')`, [room]), {})
  assert.deepEqual(await one(w.db, `select relay.pair_mail_tips('${W1}', array(select legacy_id from relay.dm_legacy_ids))`), {})
})

test('#1917 兩人對話：人寄的不放寄件那一筆；寄給人的不記；語音照樣認', { skip }, async () => {
  const w = await talk()
  const mine = (await w.ok(w.phone.send(W2, 'p02', '你好'))).id
  const [m] = all(await w.read(await w.roomOf(mine)), AI2)
  assert.deepEqual(m.tips.status.map(s => s.who), ['self'])
  const before = await w.kept()
  await w.ok(w.ai2.send(await one(w.db, `select public.asn_person_alias('${U1}')`), null, '回你'))
  assert.equal(await w.kept(), before)
  const said = await w.ok(w.e.call(W1, null, 'send', { to_node: W2, to_agent: 'p02', from_agent: 'p01', body: '語音說的', voice: true }))
  const last = all(await w.read(await w.roomOf(said.id)), AI2).at(-1)
  assert.deepEqual(last.tips.acts, ['voice'])
})

test('#1917 兩人對話：缺的只補還沒處理的；處理完的不再算一次現在的狀態', { skip }, async () => {
  const w = await talk()
  const first = await w.send('第一封'), room = await w.roomOf(first)
  await w.send('第二封')
  await w.db.exec('delete from relay.mail_tips')
  await w.ai2.ack([first])
  assert.deepEqual(all(await w.read(room), AI2).map(m => !!m.tips), [false, true])
  await w.db.exec(`update relay.mail_tips set at = now() - interval '1 hour'`)
  assert.ok(all(await w.read(room), AI2)[1].tips.now, '還沒處理的，超過 30 分鐘多給一份現在的')
  await w.ok(w.e.call(W2, null, 'room_ack', { room, as_agent: 'p02', upto: 2 }))
  assert.equal(all(await w.read(room), AI2)[1].tips.now, undefined)
})

test('#1917 群組照節點讀：每位拿自己那份，沒叫醒他的那幾則沒有', { skip }, async () => {
  const w = await talk()
  const g = await w.rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [`${W1}~p01`, `${W2}~p02`] })
  for (const body of ['@p01 一', '@p02 二']) await w.ok(w.e.call(PHN, U1, 'room_post', { room: g.id, body }))
  const mine = all(await w.read(g.id, W1), AI1)
  assert.deepEqual(mine.map(m => [m.body, m.tips?.acts]), [['@p01 一', ['group']], ['@p02 二', undefined]])
  assert.deepEqual(all(await w.read(g.id), AI2).filter(m => m.tips).map(m => m.body), ['@p02 二'])
})

test('#1917 照節點讀也給得到缺的那幾版字；提示壞掉時信照給', { skip }, async () => {
  const w = await talk()
  const room = await w.roomOf(await w.send('早安'))
  assert.equal((await w.read(room, W2, { tips: 1, tip_texts: '1' })).tip_texts[0].v, 1)
  await w.db.exec(`create or replace function relay.mail_tip_person(p_partner text, p_quotas jsonb default '{}') returns jsonb language plpgsql as $$ begin raise exception 'boom'; end $$; delete from relay.mail_tips`)
  const [m] = all(await w.read(room), AI2)
  assert.deepEqual([m.body, m.tips], ['早安', undefined])
  await w.send('壞了也寄得出去')
  assert.equal(all(await w.read(room), AI2).length, 2)
})

test('#1917 接班：前任和接手的都有同一個對象，兩邊對話併成一間，舊信的提示原樣跟過去，不多記一份', { skip }, async () => {
  const w = await talk()
  await w.db.exec(`insert into relay.partners(partner_id, tenant_id, node, current_name, engine) select 'p_0000000000000000000a', tenant_id, node, '新窗', 'claude' from relay.partners where partner_id = '${AI2.slice(2)}';
    insert into relay.roster(node, name, status, seen_at) values ('${W2}', '新窗', 'idle', now())`)
  const kept = async () => (await w.db.query('select room_id, room_seq, at::text from relay.mail_tips order by id')).rows
  await w.send('給前任')
  const next = await w.ok(w.ai1.send(W2, '新窗', '給接手的'))
  await w.db.exec(`update relay.mail_tips set at = at - interval '10 minutes'`)
  const before = await kept(), room = await w.roomOf(next.id)
  await w.db.exec(`select relay.pair_reident('${AI2}', 'p:p_0000000000000000000a')`)
  const got = all(await w.read(room), 'p:p_0000000000000000000a')
  assert.deepEqual(got.map(m => [m.body, !!m.tips]).sort(), [['給前任', true], ['給接手的', true]].sort())
  const after = await kept()
  assert.deepEqual(after.map(r => r.at), before.map(r => r.at))
  assert.deepEqual(new Set(after.map(r => r.room_id)), new Set([room]))
})

test('#1917 關回舊信箱：舊信沿用當時那一份提示，不記成現在的；處理過的不另外記', { skip }, async () => {
  const w = await talk()
  const [seen, open] = [await w.send('處理過的'), await w.send('還沒處理')]
  await w.ai2.ack([seen])
  await w.db.exec(`update relay.mail_tips set at = now() - interval '2 days'`)
  await w.db.exec(`delete from relay.mail_tips where room_seq = 1`)
  await w.db.exec(`select relay.dm_return_batch('${U1}', 100, null)`)
  const back = (await w.db.query(`select mail_id, at < now() - interval '1 day' as old from relay.mail_tips where mail_id is not null`)).rows
  assert.deepEqual(back, [{ mail_id: open, old: true }])
})

test('#1917 積了很多封舊信：同一個人現在的狀態只查一次', { skip }, async () => {
  const w = await talk()
  let room
  for (let i = 0; i < 5; i++) room = await w.roomOf(await w.send(`第 ${i} 封`))
  await w.db.exec(`update relay.mail_tips set at = now() - interval '1 hour';
    create sequence relay.asked; alter function relay.mail_tip_person(text, jsonb) rename to person_real;
    create function relay.mail_tip_person(p_partner text, p_quotas jsonb default '{}') returns jsonb language plpgsql as $$ begin perform nextval('relay.asked'); return relay.person_real(p_partner, p_quotas); end $$`)
  assert.equal(all(await w.read(room), AI2).filter(m => m.tips.now).length, 5)
  assert.equal(await one(w.db, 'select last_value::int from relay.asked'), 2)
})

test('#9005 兩人對話：夥伴寄的、人寄的都帶登入方式和帳號；寄件的設備停用就不帶', { skip }, async () => {
  const w = await talk()
  await w.db.exec(`alter table auth.users add column if not exists raw_app_meta_data jsonb; update auth.users set raw_app_meta_data = '{"provider":"google"}'`)
  const full = { provider: 'google', name: 'a@x.y' }
  const tips = async id => all(await w.read(await w.roomOf(id)), AI2)[0].tips
  const ai = await w.send('早安')
  assert.deepEqual((await tips(ai)).login, full)
  assert.deepEqual((await w.ok(w.e.call(W2, null, 'inbox&tips=1'))).messages[0].tips.login, full, '舊信箱拿到同一份')
  assert.deepEqual((await tips((await w.ok(w.phone.send(W2, 'p02', '你好'))).id)).login, full)
  await w.db.exec(`update relay.nodes set status = 'revoked' where id = '${W1}'`)
  assert.equal('login' in await tips(ai), false)
})

test('#2040 兩人對話：帶收信夥伴自己的固定提醒，不帶寄信那位的', { skip }, async () => {
  const w = await talk()
  await one(w.db, 'select public.asn_relay_partner_note_set($1, $2, $3)', [W1, AI1.slice(2), '寄信那位的'])
  const ai = await w.send('早安'), room = await w.roomOf(ai)
  const note = async () => all(await w.read(room), AI2)[0].tips.note
  assert.equal(await note(), undefined)
  await one(w.db, 'select public.asn_relay_partner_note_set($1, $2, $3)', [W2, AI2.slice(2), '收信這位的'])
  assert.equal((await note()).text, '收信這位的')
})
