import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { SNAPSHOT_SQL, readMigration, runnable } from '../tools/schema-lib.mjs'
import { bare, compatWorlds, fnOf, lastBody, PC_WIN, PHONE_WIN, rowIds } from './_dm_world.mjs'
import { one, all, U1, U2, T1, PHN, PC, W1, W2, P1, P2, ME, AI1 } from './_dm_fixture.mjs'

closeAtEnd()
const BASE = '20261226020000_pair_compat_rest.sql', HOOKS = '20261226020100_pair_compat_rest_hooks.sql'
const downOf = f => readMigration(`../rollback/${f.replace('.sql', '_down.sql')}`)
const { open, skip, world } = await compatWorlds()
const uuid = () => crypto.randomUUID()
const id = r => { assert.equal(r.status, 200, JSON.stringify(r)); return r.body.id }
const alias = w => one(w.db, `select public.asn_person_alias('${U1}')`)
const sync = (w, node, marks) => w.ok(w.e.call(node, U1, 'read_sync', { marks }))
const roomOf = async w => (await w.ok(w.e.call(PHN, U1, 'pair_open', { partner_id: P1 }))).room
const readSeq = (w, who = ME) => one(w.db, 'select read_seq::int from relay.room_members where identity = $1', [who])

test('#3069 已讀同步：舊版看過，新版的未讀跟著消並收到同步鈴；新版看過，舊版拿得到同一個位置；只進不退', { skip }, async () => {
  const w = await world()
  await w.rpc('asn_relay_set_node_caps', { p_node: PC, p_caps: { dm_sync: 1 } })
  const to = await alias(w), room = await roomOf(w)
  for (const n of [1, 2, 3]) id(await w.ai1.send(PHN, to, `第 ${n} 封`))
  await w.db.query(`update relay.room_messages set at = now() - make_interval(mins => 10 - seq::int) where room_id = $1`, [room])
  const at = await all(w.db, 'select floor(extract(epoch from at) * 1000)::float8 ms from relay.room_messages order by seq')
  assert.equal(await readSeq(w), 0)
  w.e.takeBells()
  const first = await sync(w, PHN, [{ key: P1, at: at[1].ms }, { key: 'n:nope/x', at: at[1].ms }])
  assert.equal(first.marks[P1], at[1].ms)
  assert.equal('sync_topics' in first, false)
  assert.equal(await readSeq(w), 2)
  assert.deepEqual(w.e.takeBells(), ['bell-pc sync'])
  await sync(w, PHN, [{ key: P1, at: at[0].ms }])
  assert.deepEqual([await readSeq(w), w.e.takeBells()], [2, []], '舊位置晚到不會倒退、不多敲')
  await w.ok(w.e.call(PC, U1, 'room_read', { room, mark: true }))
  assert.equal(await readSeq(w), 3)
  assert.equal((await sync(w, PHN, [])).marks[P1], at[2].ms, '新版看過，舊版拿得到')
  await sync(w, PHN, [{ key: P1, at: Date.now() + 60_000 }])
  assert.equal(await readSeq(w), 3)
  assert.equal((await w.e.call(PHN, null, 'read_sync', { marks: [] })).status, 401)
  assert.equal((await w.e.call(PHN, U2, 'read_sync', { marks: [{ key: P1, at: 5 }] })).status, 403)
})

test('#3069 升級成群組：從對話複製最近四十則，舊信與新信接得起來、信任照原訊息、原對話不動', { skip }, async () => {
  const w = await world({ on: false })
  const to = await alias(w)
  const say = async (n, mine) => { id(await (mine ? w.phone.send(W1, 'p01', `第 ${n} 則`) : w.ai1.send(PHN, to, `第 ${n} 則`))); await w.db.exec(`update relay.messages set created_at = created_at - interval '1 minute'; update relay.room_messages set at = at - interval '1 minute'`) }
  for (let n = 1; n <= 10; n++) await say(n, n % 2 === 1)
  await w.turn(true)
  for (let n = 11; n <= 45; n++) await say(n, n % 2 === 1)
  const room = await one(w.db, `select id from relay.rooms where kind = 'pair'`)
  const before = await all(w.db, 'select * from relay.room_messages where room_id = $1 order by seq', [room])
  const g = await w.rpc('asn_relay_group_upgrade', { p_user: U1, p_node: PHN, p_src_node: W1, p_src_agent: 'p01', p_seed: 40, p_name: null, p_extra: [`${W2}~p02`] })
  assert.equal(g.copied, 40)
  const seeds = await all(w.db, 'select body, trust, owner_signed, from_kind, from_member from relay.room_messages where room_id = $1 and is_seed order by seq', [g.id])
  assert.deepEqual(seeds.map(m => m.body), Array.from({ length: 40 }, (_, i) => `第 ${i + 6} 則`))
  assert.deepEqual([seeds[0], seeds[1], seeds.at(-1)].map(m => [m.trust, m.owner_signed, m.from_kind, m.from_member]), [['member', false, 'ai', `${W1}~p01`], ['owner', true, 'human', `~u:${U1}`], ['owner', true, 'human', `~u:${U1}`]])
  assert.deepEqual(await all(w.db, 'select * from relay.room_messages where room_id = $1 order by seq', [room]), before)
})

const OPENING = `create function relay.test_opening() returns trigger language plpgsql as $$ begin perform relay.room_append(new.id, '~sys', 'member', '開場', '{}', 'system', false, null); return null; end $$;
  create trigger test_opening after insert on relay.rooms for each row when (new.kind = 'group') execute function relay.test_opening()`
async function upgradeAfterOpening(w) {
  id(await w.phone.send(W1, 'p01', '本人一')); id(await w.ai1.send(PHN, await alias(w), '夥伴二')); id(await w.phone.send(W1, 'p01', '本人三'))
  await w.db.exec(OPENING)
  const g = await w.rpc('asn_relay_group_upgrade', { p_user: U1, p_node: PHN, p_src_node: W1, p_src_agent: 'p01', p_seed: 40, p_name: null, p_extra: [`${W2}~p02`] })
  assert.ok(g.id, JSON.stringify(g))
  return (await all(w.db, 'select seq::int, body, owner_signed from relay.room_messages where room_id = $1 and (is_seed or seq = 1) order by seq', [g.id])).map(m => [m.seq, m.body, m.owner_signed])
}
const SIGNED = [[1, '開場', false], [2, '本人一', true], [3, '夥伴二', false], [4, '本人三', true]]
test('#3069 升級成群組：新群組一開始就有別的訊息時，本人簽章仍標在對的那幾則', { skip }, async () => {
  assert.deepEqual(await upgradeAfterOpening(await world()), SIGNED)
})

async function stuck(w, min) {
  await w.db.exec(`update relay.messages set created_at = created_at - interval '${min} minutes' where acked_at is null;
    update relay.room_messages set at = at - interval '${min} minutes'; update relay.nodes set last_seen_at = now()`)
  const run = () => w.rpc('asn_relay_inbox_watch', { p_send: true })
  await run()
  await w.db.exec(`update relay.inbox_watch set alert_since = alert_since - interval '20 minutes', stuck_since = stuck_since - interval '20 minutes'`)
  const r = await run()
  return { r, notes: (await all(w.db, `select distinct body from relay.messages where kind = 'notice:inbox_watch'`)).map(m => m.body), log: (await all(w.db, `select node, note, cnt, agents from relay.inbox_watch_log order by at, node`)) }
}

test('#3069 卡信看門：新路處理完的舊信不誤報；真的卡在對話裡的照樣報，封數與名字對；新舊兩邊合計', { skip }, async () => {
  const w = await world()
  const room = await roomOf(w)
  const okd = id(await w.phone.send(W1, 'p01', '先收一封'))
  await w.w1.pull(); await w.w1.ack([okd])
  await w.moved({ rows: [{ id: uuid(), node: W1, agent: 'p01' }, ] })
  await w.ok(w.e.call(W1, null, 'room_ack', { room, as_agent: 'p01', upto: 2 }))
  const quiet = await stuck(w, 90)
  assert.deepEqual([quiet.r.stuck, quiet.notes], [0, []], JSON.stringify(quiet.log))

  id(await w.phone.send(W1, 'p01', '卡住的一')); id(await w.phone.send(W1, 'p01', '卡住的二'))
  await w.turn(false); id(await w.phone.send(W1, 'p01', '舊表裡卡住的')); await w.turn(true)
  await w.db.exec(`update relay.room_cursors set acked_at = now() - interval '2 hours'`)
  const loud = await stuck(w, 90)
  assert.deepEqual([loud.r.stuck, loud.r.alert, loud.notes.length], [1, 1, 1], JSON.stringify(loud))
  assert.match(loud.notes[0], /^家用機：收信可能卡住了\n還在線，但寄給 p01 的 3 封信都沒有送到，最舊的已經等了 90 分鐘。可能要重開 ASN。\n額度：查不到$/)
  await w.w1.ack((await w.w1.pull()).map(m => m.id))
  await w.rpc('asn_relay_inbox_watch', { p_send: true })
  assert.equal(await one(w.db, `select state from relay.inbox_watch where node = '${W1}'`), 'ok')
})

test('#3069 卡信看門：從來沒收過信的視窗不算卡住；畫面關著的電腦不替本人的信報警', { skip }, async () => {
  const w = await world()
  id(await w.ai1.send(W2, 'p02', '沒人在收'))
  id(await w.ai1.send(PHN, await alias(w), '給本人'))
  await w.db.exec(`update relay.asn_presence set updated_at = now() - interval '1 hour' where node = '${PC}'`)
  const r = await stuck(w, 90)
  assert.deepEqual([r.r.stuck, r.notes], [0, []], JSON.stringify(r.log))
})

test('#3069 橋寄的通知：回的是兩人對話裡的信也寄得出去、對得回原信；同一封最多三則；別台不能拿別人的信來寄', { skip }, async () => {
  const w = await world()
  const mail = id(await w.phone.send(W1, 'p01', '請處理'))
  const notice = (node, x = {}) => w.e.call(node, null, 'bridge_notice', { reply_to: mail, body: '轉交失敗', ...x })
  assert.equal((await notice(W1)).body.notify, 'sent')
  const [m] = await w.phone.recv()
  assert.deepEqual([m.kind, m.from_agent, m.reply_to, m.body], ['notice:bridge', 'ASN 通知', mail, '家用機：轉交失敗'])
  assert.equal(await one(w.db, 'select count(*)::int from relay.room_messages'), 1, '通知不進對話')
  assert.deepEqual([(await notice(W1)).body.notify, (await notice(W1)).body.notify, (await notice(W1)).body.notify], ['sent', 'sent', 'per_mail_limit'])
  for (const n of [W2, PC, 'oth4d5']) assert.deepEqual([(await notice(n)).status, (await notice(n)).body.error], [422, 'no_origin'], n)
  assert.equal((await notice(W1, { reply_to: uuid() })).status, 422)
  await w.db.exec(`update relay.room_messages set at = at - interval '25 hours'`)
  assert.equal((await notice(W1)).status, 422, '超過一天的不收')
})

async function day(w) {
  const { db, rpc, e } = w
  const out = []
  const put = async (label, p) => { out.push([label, await p, e.takeBells()]); await db.exec('select pg_sleep(0.002)') }
  const to = await alias(w)
  const a = id(await w.phone.send(W1, 'p01', '一')); id(await w.ai1.send(PHN, to, '二')); id(await w.ai2.send(W1, 'p01', '三'))
  await put('已讀', w.e.call(PHN, U1, 'read_sync', { marks: [{ key: P1, at: 1e12 }, { key: 'g:x', at: 1e12 }, { key: 'x', at: 1 }] }))
  await put('已讀', w.e.call(PC, U1, 'read_sync', { marks: [{ key: P1, at: 5 }] }))
  await put('橋通知', e.call(W1, null, 'bridge_notice', { reply_to: a, body: '轉交失敗' }))
  await put('橋通知', e.call(W2, null, 'bridge_notice', { reply_to: a, body: '轉交失敗' }))
  await put('升級', rpc('asn_relay_group_upgrade', { p_user: U1, p_node: PHN, p_src_node: W1, p_src_agent: 'p01', p_seed: 40, p_name: null, p_extra: [`${W2}~p02`] }))
  await w.ai1.ack([a])
  await db.exec(`update relay.messages set acked_at = now() - interval '2 hours' where acked_at is not null`)
  await put('看門', stuck(w, 90))
  await put('額度', rpc('asn_relay_inbox_quota_line', { p_node: W1 }))
  await put('收信', w.phone.recv())
  out.push(await all(db, 'select jsonb_strip_nulls(to_jsonb(m)) m from relay.messages m order by m.created_at, m.to_node, m.id'), await all(db, 'select key, read_at from relay.read_marks order by key'),
    await all(db, 'select seq, from_member, trust, owner_signed, body, from_kind, is_seed from relay.room_messages order by seq'), await all(db, 'select node, state, level, last_count, stuck_agents, orphan_count from relay.inbox_watch order by node'))
  return rowIds(out).replace(/"g[0-9a-f]{12,}"/g, '"群組"').replace(/最舊的已經等了 \d+ 分鐘/g, '等了')
}

test('#3069 開關關著：已讀、橋通知、升級成群組、卡信看門與額度那一行，和套用前逐字相同', { skip }, async () => {
  const a = await day(await world({ on: false, upto: BASE })), b = await day(await world({ on: false }))
  assert.ok(a.length > 5000 && /收信可能卡住了/.test(a), String(a.length))
  assert.doesNotMatch(b, /reply_ref|sync_topics/)
  assert.deepEqual(b.split('\n'), a.split('\n'))
})

const iso = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
async function quotaStuck(w) {
  const to = await alias(w)
  await w.db.query(`insert into relay.asn_accounts(node, accounts) values ('${W1}', $1::jsonb)`, [JSON.stringify([{ vendor: 'claude', email: 'a@x.tw', current: true }])])
  await w.db.query(`insert into relay.asn_user_accounts(user_id, vendor, account, windows) values ('${U1}', 'claude', 'a@x.tw', $1::jsonb)`,
    [JSON.stringify([{ name: 'weekly', left_pct: 60, read_at: iso(Date.now() - 60_000), read_node: W1, resets_at: iso(Date.now() + 72_000_000) }])])
  id(await w.ai1.send(PHN, to, '夥伴先說')); id(await w.phone.send(W1, 'p01', '收過的'))
  const line = () => w.rpc('asn_relay_inbox_quota_line', { p_node: W1 })
  const wait = () => w.db.exec(`update relay.room_messages set at = at - interval '20 minutes'`)
  await wait()
  const quiet = [await line()]
  await w.w1.ack((await w.w1.pull()).map(m => m.id))
  id(await w.phone.send(W1, 'p01', '卡住的'))
  quiet.push(await line())
  await wait()
  return [...quiet, await line()]
}
async function upgradeMoved(w) {
  await w.turn(false)
  id(await w.phone.send(W1, 'p01', '沒搬的舊信'))
  await w.db.exec(`update relay.messages set created_at = created_at - interval '2 hours'`)
  await w.turn(true)
  await w.moved({ rows: [{ id: uuid(), node: W1, agent: 'p01' }], body: '搬過的舊信' })
  await w.db.exec('update relay.messages set owner_signed = false where id in (select legacy_id from relay.dm_legacy_ids); update relay.room_messages set owner_signed = false')
  id(await w.phone.send(W1, 'p01', '新的'))
  const g = await w.rpc('asn_relay_group_upgrade', { p_user: U1, p_node: PHN, p_src_node: W1, p_src_agent: 'p01', p_seed: 40, p_name: null, p_extra: [`${W2}~p02`] })
  assert.ok(g.id, JSON.stringify(g))
  return (await all(w.db, 'select body, from_kind, trust, owner_signed from relay.room_messages where room_id = $1 and is_seed order by seq', [g.id])).map(m => Object.values(m))
}
const HELD = {
  額度那一行: async w => assert.deepEqual(await quotaStuck(w), ['額度：查不到', '額度：查不到', '額度：正常'], '從沒收過、還沒卡滿十五分鐘的不算；在對話裡收過又卡住的才講額度'),
  升級時搬過的舊信: async w => assert.deepEqual(await upgradeMoved(w), [['沒搬的舊信', 'human', 'owner', true], ['搬過的舊信', 'human', 'member', false], ['新的', 'human', 'owner', true]]),
  橋通知不回系統訊息: async w => {
    const note = await w.ok(w.e.call(W1, null, 'chat_note', { partner_id: P1, code: 'handover_ok' }))
    const notice = reply_to => w.e.call(PC, null, 'bridge_notice', { reply_to, body: '轉交失敗' })
    const r = await notice(note.id)
    assert.deepEqual([r.status, r.body.error], [422, 'no_origin'])
    assert.equal((await notice(id(await w.ai1.send(PHN, await alias(w), '真的信')))).body.notify, 'sent', '同一個對話裡的信照樣寄得出去')
  },
  已讀同步取較新的那個: async w => {
    const room = await roomOf(w), to = await alias(w)
    const ms = seq => one(w.db, 'select floor(extract(epoch from at) * 1000)::float8 from relay.room_messages where room_id = $1 and seq = $2', [room, seq])
    id(await w.ai1.send(PHN, to, '一'))
    await w.db.exec(`update relay.room_messages set at = at - interval '1 hour'`)
    const later = await ms(1) + 60_000
    assert.equal((await sync(w, PHN, [{ key: P1, at: later }])).marks[P1], later, '舊版記的比較新，照舊版的')
    assert.equal(await readSeq(w), 1)
    id(await w.ai1.send(PHN, to, '二'))
    await w.ok(w.e.call(PC, U1, 'room_read', { room, mark: true }))
    assert.equal((await sync(w, PHN, [])).marks[P1], await ms(2), '新版讀得比較後面，照新版的')
  },
  已讀同步不把自己的話當未讀: async w => {
    id(await w.ai1.send(PHN, await alias(w), '夥伴說')); id(await w.phone.send(W1, 'p01', '我回'))
    await w.db.exec(`update relay.room_messages set at = at - interval '1 hour' where seq = 1`)
    assert.equal(await readSeq(w), 0)
    await sync(w, PHN, [{ key: P1, at: Date.now() - 1_800_000 }])
    assert.equal(await readSeq(w), 2)
  },
}
for (const [what, check] of Object.entries(HELD)) {
  test(`#3069 ${what}：照規則給，不多不少`, { skip }, async () => check(await world()))
}

for (const [why, file, from, to, red] of [
  ['額度那一行要看對話裡卡住的信', HOOKS, 'from relay.mail_waiting(p_node) w\n', 'from (select * from relay.messages o where o.to_node = p_node and o.acked_at is null) w\n', '額度那一行'],
  ['額度那一行要認對話裡收過的', HOOKS, "\n                       or relay.pair_last_ack(p_node, w.to_agent) is not null)", ')', '額度那一行'],
  ['升級時搬過的舊信只複製一次', HOOKS, '\n          and not (v_on and exists (select 1 from relay.dm_legacy_ids l where l.legacy_id = m.id))', '', '升級時搬過的舊信'],
  ['升級時信任照原訊息', HOOKS, "coalesce(r.trust, case when r.dir = 'me' then 'owner' else 'member' end)", "case when r.dir = 'me' then 'owner' else 'member' end", '升級時搬過的舊信'],
  ['橋通知不能回系統訊息', BASE, " and m.from_kind is distinct from 'system' and m.at > now()", ' and m.at > now()', '橋通知不回系統訊息'],
  ['舊版記的比較新時照舊版的', BASE, 'greatest(x.ms, (p_marks ->> x.key)::bigint)', 'x.ms', '已讀同步取較新的那個'],
  ['新版讀得比較後面時照新版的', BASE, 'greatest(x.ms, (p_marks ->> x.key)::bigint)', 'coalesce((p_marks ->> x.key)::bigint, x.ms)', '已讀同步取較新的那個'],
  ['自己的話不算未讀', BASE, "m.seq > r.read_seq and m.from_identity is distinct from v_me", 'm.seq > r.read_seq', '已讀同步不把自己的話當未讀'],
]) {
  test(`#3069 還原驗證：拿掉「${why}」→ 上面對應的要紅`, { skip }, async () => {
    const w = await world({ mutate: { [file]: s => {
      assert.equal(s.split(from).length, 2, why)
      return s.replace(from, () => to).replace(/alter table relay\.messages add column [^;]+;/, '')
    } } })
    await assert.rejects(HELD[red](w), { code: 'ERR_ASSERTION' }, red)
  })
}

const REDEFINED = ['public.asn_relay_inbox_quota_line', 'public.asn_relay_inbox_watch', 'public.asn_relay_read_sync', 'public.asn_relay_send_bridge_notice', 'relay.group_build_upgrade']
test('#3069 靜態與回復檔：既有函式的回復檔換回上一版；退回後函式、欄位和套用前相同，還能再套一次', { skip }, async () => {
  assert.deepEqual([...readMigration(HOOKS).matchAll(/create or replace function ([\w.]+)\(/gi)].map(m => m[1]).sort(), REDEFINED)
  for (const n of REDEFINED) assert.equal(fnOf(downOf(HOOKS), n), lastBody(n, BASE), `${n} 回復檔`)
  assert.equal(fnOf(downOf(BASE), 'relay.stored_letter'), lastBody('relay.stored_letter', BASE))
  for (const f of [BASE, HOOKS]) {
    assert.deepEqual(destructiveParts(readMigration(f)), [], f)
    for (const sql of [readMigration(f), downOf(f)]) assert.match(sql, /^begin;\n\nset local lock_timeout = '5s';$/m)
  }
  const snapshot = fs.readFileSync(SNAPSHOT_SQL, 'utf8')
  const { db } = await open({ upto: BASE })
  const funcs = async () => Object.fromEntries((await all(db, `select p.oid::regprocedure::text f, p.prosrc s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'relay')`)).map(r => [r.f, bare(r.s)]))
  const old = await funcs(), snap = await one(db, snapshot)
  for (const f of [BASE, HOOKS]) await db.exec(runnable(readMigration(f)))
  for (const f of [HOOKS, BASE]) await db.exec(downOf(f))
  assert.deepEqual(await funcs(), old)
  const back = await one(db, snapshot)
  for (const part of ['columns', 'indexes', 'constraints']) assert.deepEqual(back[part], snap[part], part)
  for (const f of [BASE, HOOKS]) await db.exec(runnable(readMigration(f)))
})

for (const [why, file, from, to, check] of [
  ['看門要把新路處理完的舊信扣掉', BASE, 'if relay.dm_rooms_on_node(p_node) then\n    return query select w.desk', 'if false then\n    return query select w.desk',
    async w => {
      const { room, seq } = await w.moved({ rows: [{ id: uuid(), node: W1, agent: 'p01' }] })
      await w.ok(w.e.call(W1, null, 'room_ack', { room, as_agent: 'p01', seqs: [seq] }))
      return (await one(w.db, `select count(*)::int from relay.mail_waiting('${W1}')`)) > 0
    }],
  ['只有這台收得到的信才能拿來寄橋通知', BASE, ' and relay.dm_identity_has_node(k.identity, p_node);', ';',
    async w => { const m = id(await w.phone.send(W1, 'p01', 'x')); return (await w.e.call(W2, null, 'bridge_notice', { reply_to: m, body: 'x' })).status === 200 }],
  ['升級時簽章標在剛寫進去的那一則', HOOKS, 'q.seq = v_last;', 'q.seq = v_copied;',
    async w => JSON.stringify(await upgradeAfterOpening(w)) !== JSON.stringify(SIGNED)],
  ['看過的位置只到標記的時間為止', BASE, '\n       and floor(extract(epoch from m.at) * 1000) > r.ms;', ';',
    async w => {
      id(await w.ai1.send(PHN, await alias(w), '一')); id(await w.ai1.send(PHN, await alias(w), '二'))
      await w.db.exec('update relay.room_messages set at = at - interval \'1 hour\' where seq = 1')
      await sync(w, PHN, [{ key: P1, at: Date.now() - 1_800_000 }])
      return await readSeq(w) !== 1
    }],
]) {
  test(`#3069 還原驗證：拿掉「${why}」就會壞`, { skip }, async () => {
    assert.equal(await check(await world()), false, '原本是擋住的')
    const bad = await world({ mutate: { [file]: s => {
      assert.equal(s.split(from).length, 2, why)
      return s.replace(from, () => to).replace(/alter table relay\.messages add column [^;]+;/, '')
    } } })
    assert.equal(await check(bad), true, '拿掉就擋不住')
  })
}
assert.ok(P2 && T1 && AI1 && PC_WIN && PHONE_WIN)
