import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { destructiveParts } from '../../release/migration_risk.mjs'
import { readMigration } from '../tools/schema-lib.mjs'
import { one, U1, U2, T1, PHN, W1, W2, Q2, P1, ME, AI1 } from './_dm_fixture.mjs'
import { compatWorlds } from './_dm_world.mjs'

closeAtEnd()
const FILE = '20261228120000_node_read.sql'
const mig = readMigration(FILE), down = readMigration(`../rollback/${FILE.replace('.sql', '_down.sql')}`)
const { skip, world } = await compatWorlds()
const LOOSE = 'n:wrk9b2/loose'
const READ = 'public.asn_relay_node_read(text, uuid, text, bigint, integer)'

async function group(opts, { late = false } = {}) {
  const w = await world(opts)
  await w.db.exec(`update relay.asn_presence set updated_at = now(); insert into relay.asn_presence(node, window_name, version, status, kind) values
    ('${W1}', 'p01', '0.4.0', 'online', 'headless'), ('${W1}', 'loose', '0.4.0', 'online', 'headless'), ('${W2}', 'p02', '0.4.0', 'online', 'headless')`)
  const g = await w.rpc('asn_relay_group_create', { p_user: U1, p_node: PHN, p_name: '案子', p_ai: [...(late ? [] : [`${W1}~p01`]), `${W2}~p02`] })
  const say = (body, x = {}) => w.ok(w.e.call(PHN, U1, 'room_post', { room: g.id, body, ...x }))
  for (const body of ['一', '@p01 二', '三']) await say(body)
  assert.equal((await w.rpc('asn_relay_group_ai_add', { p_user: U1, p_node: PHN, p_room: g.id, p_keys: [`${W1}~loose`] })).error ?? null, null)
  const joined = await one(w.db, `select visible_from_seq::int from relay.room_members where room_id = $1 and member = '${W1}~loose'`, [g.id])
  for (const body of ['@loose 四', '@p01 五', '大家看一下', '@p02 七']) await say(body)
  return { ...w, room: g.id, joined, say }
}
async function pair(opts) {
  const w = await world(opts)
  const open = await w.rpc('asn_relay_pair_open', { p_node: W1, p_label: 'loose', p_signed_user: null, p_peer_person: false, p_peer_partner: P1, p_peer_node: null, p_peer_label: null })
  for (const [from, body] of [['loose', '甲'], ['p01', '乙'], ['loose', '丙']]) await w.ok(w.e.call(W1, null, 'room_post', { room: open.room, as_agent: from, body }))
  return { ...w, room: open.room }
}
const byNode = (w, since, x = {}, node = W1, user = null) => w.ok(w.e.call(node, user, 'room_read', { room: w.room, since, by_node: true, ...x }))
const single = (w, agent, since, x = {}, user = null, node = W1) => w.ok(w.e.call(node, user, 'room_read', { room: w.room, since, limit: 200, ...(agent ? { as_agent: agent } : {}), mark: false, ...x }))
const viewOf = (out, id) => out.views.find(v => v.id === id)
const seenBy = (out, id) => {
  const shared = new Map(out.messages.map(m => [m.seq, m]))
  return viewOf(out, id).messages.map(m => ({ ...shared.get(m.seq), ...m }))
}
const reads = w => one(w.db, 'select jsonb_object_agg(member, read_seq) from relay.room_members where room_id = $1', [w.room])

async function sameAsAlone(w) {
  await byNode(w, 0)
  const out = await byNode(w, 0)
  assert.equal(out.kind, 'group')
  assert.equal(out.full, false)
  assert.equal('skipped' in out, false, '只問自己的成員')
  assert.deepEqual(out.views.map(v => [v.id, v.agent, v.visible_from_seq]), [[LOOSE, 'loose', w.joined], [AI1, 'p01', 0]])
  assert.deepEqual(seenBy(out, AI1), (await single(w, 'p01', 0)).messages)
  assert.deepEqual(seenBy(out, LOOSE), (await single(w, 'loose', 0)).messages)
  const forMe = id => seenBy(out, id).filter(m => m.for_me).map(m => m.body)
  assert.deepEqual(forMe(AI1), ['一', '@p01 二', '三', '@p01 五', '大家看一下'])
  assert.deepEqual(forMe(LOOSE), ['@loose 四', '大家看一下'])
  assert.equal(out.messages.filter(m => m.body === '大家看一下').length, 1)
  assert.ok(viewOf(out, AI1).messages.every(m => !('body' in m)), '內文只回一份')
}

test('#5162 群組照節點讀：一次回這台每位成員各自的 for_me，和各自單獨讀的逐字相同', { skip }, async () => {
  await sameAsAlone(await group())
})

test('#5162 分頁：兩位看得到的起點不同，任一頁都不會越過別人還沒拿到的那一段', { skip }, async () => {
  const w = await group()
  for (const limit of [1, 2, 3, 5]) {
    const got = { [AI1]: [], [LOOSE]: [] }
    let since = 0
    for (let i = 0; i < 40; i++) {
      const out = await byNode(w, since, { limit })
      const top = Math.max(...out.messages.map(m => m.seq))
      for (const id of [AI1, LOOSE]) {
        const all = (await single(w, id === AI1 ? 'p01' : 'loose', since)).messages.map(m => m.seq).filter(seq => seq <= top)
        assert.deepEqual(viewOf(out, id).messages.map(m => m.seq), all, `一頁 ${limit} 則、從 ${since} 起`)
        got[id].push(...all)
      }
      if (!out.full) { assert.equal(top, out.last_seq); break }
      since = top
    }
    assert.equal(got[AI1].at(-1), got[LOOSE].at(-1))
  }
})

async function lateOnly(opts) {
  const w = await group(opts, { late: true })
  const want = (await single(w, 'loose', 0)).messages.map(m => m.seq), got = []
  assert.ok(w.joined > 1 && want.length > 2)
  for (let since = 0, more = true; more;) {
    const out = await byNode(w, since, { limit: 2 })
    assert.deepEqual(out.views.map(v => v.id), [LOOSE])
    const seqs = out.messages.map(m => m.seq)
    assert.ok(seqs.length, `從 ${since} 起回了空頁`)
    got.push(...seqs)
    since = seqs.at(-1); more = out.full
  }
  assert.deepEqual(got, want)
  const end = await byNode(w, got.at(-1))
  assert.deepEqual([end.messages, end.full], [[], false])
}

test('#5162 這台的成員全是後來才加入的：第一頁就有內容、翻得到底；讀到底再問說沒有了', { skip }, async () => {
  await lateOnly()
})

test('#5162 兩人對話照節點讀：兩邊都在這台時各有一格，帶各自的書籤', { skip }, async () => {
  const w = await pair()
  const out = await byNode(w, 0)
  assert.equal(out.kind, 'pair')
  assert.deepEqual(out.views.map(v => [v.id, v.agent, v.key, v.visible_from_seq, v.cursor]), [
    [LOOSE, 'loose', LOOSE, 0, { delivered_seq: 1, acked_seq: 1, acked_ahead: [] }],
    [AI1, 'p01', AI1, 0, { delivered_seq: 0, acked_seq: 0, acked_ahead: [] }],
  ])
  const forMe = id => seenBy(out, id).filter(m => m.for_me).map(m => m.body)
  assert.deepEqual([forMe(AI1), forMe(LOOSE)], [['甲', '丙'], ['乙']])
  const bare = seenBy(out, AI1).map(({ letter, ...m }) => m)
  assert.deepEqual(bare, (await single(w, 'p01', 0)).messages)
  const listed = await w.ok(w.e.call(W1, null, 'room_list'))
  assert.deepEqual(listed.pairs.map(p => [p.key, p.visible_from_seq]).sort(), [[LOOSE, 0], [AI1, 0]].sort())
})

async function namelessPeer(opts) {
  const w = await world(opts)
  const open = await w.rpc('asn_relay_pair_open', { p_node: W1, p_label: null, p_signed_user: null, p_peer_person: false, p_peer_partner: P1, p_peer_node: null, p_peer_label: null })
  assert.equal(open.error ?? null, null)
  await w.ok(w.e.call(W1, null, 'room_post', { room: open.room, as_agent: 'p01', body: '在嗎' }))
  const at = { ...w, room: open.room }
  assert.deepEqual((await byNode(at, 0)).views.map(v => [v.id, v.key]), [[`n:${W1}`, `n:${W1}`], [AI1, AI1]])
  await w.db.exec(`update relay.partners set current_name = null where partner_id = '${P1}'`)
  const out = await byNode(at, 0)
  assert.deepEqual(out.views.map(v => [v.id, v.key]), [[`n:${W1}`, `n:${W1}`]])
  assert.deepEqual(out.skipped, [{ id: AI1, error: 'not_member' }])
}

test('#5162 兩人對話：同台那位夥伴的名字讓出去了，他那一格不拿別人的來頂，記成讀不到', { skip }, async () => {
  await namelessPeer()
})

async function letters() {
  const w = await pair()
  const meet = await w.rpc('asn_relay_pair_open', { p_node: PHN, p_label: null, p_signed_user: U1, p_peer_person: false, p_peer_partner: P1, p_peer_node: null, p_peer_label: null })
  await w.ok(w.e.call(PHN, U1, 'room_post', { room: meet.room, body: '本人說的', expects_reply: true }))
  await w.ok(w.e.call(PHN, U1, 'room_post', { room: meet.room, body: '講電話說的', voice: true, expects_reply: false }))
  const { pairs } = await w.ok(w.e.call(W1, null, 'room_list'))
  const inbox = (await w.ok(w.e.call(W1, null, 'inbox'))).messages
  const reads = []
  for (const room of [w.room, meet.room]) reads.push(await byNode(w, 0, { room }))
  return { pairs, inbox, reads }
}

const steady = v => {
  const seen = { id: new Map(), at: new Map(), room: new Map() }
  const nth = (kind, raw, name) => { if (!seen[kind].has(raw)) seen[kind].set(raw, name(seen[kind].size + 1)); return seen[kind].get(raw) }
  const order = JSON.stringify([v.reads, v.inbox, v.pairs])
  const stamps = [...new Set(order.match(/\d{4}-\d\d-\d\dT[\d:.]+\+00:00/g))].sort()
  return JSON.parse(`{"reads":${JSON.stringify(v.reads)},"inbox":${JSON.stringify(v.inbox)},"pairs":${JSON.stringify(v.pairs)}}`
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, m => nth('id', m, n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`))
    .replace(/dm-[0-9a-f]{20}/g, m => nth('room', m, n => `dm-${String(n).padStart(20, '0')}`))
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+\+00:00/g, m => `2026-12-24T00:00:${String(stamps.indexOf(m)).padStart(2, '0')}.5+00:00`))
}

test('#5162 兩人對話的每一封待處理信，帶的寄件資料拼起來和舊的收信動作逐字相同', { skip }, async () => {
  const { inbox, reads } = await letters()
  const made = reads.flatMap(out => out.views.flatMap(v => seenBy(out, v.id).filter(m => m.for_me).map(m => (
    { ...m.letter, id: m.legacy_id, to_node: W1, body: m.body, created_at: m.at, expects_reply: m.expects_reply, fanout_id: null, voice: m.voice, room: out.room, seq: m.seq }))))
  const byId = list => Object.fromEntries(list.map(m => [m.id, m]))
  assert.equal(inbox.length, 5)
  assert.deepEqual(byId(made), byId(inbox))
})

test('#5162 橋的測試吃的那一份就是後台現在真的回的（shared/test-vectors/node-read.json）', { skip }, async () => {
  const vector = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/node-read.json', import.meta.url), 'utf8'))
  const now = steady(await letters())
  const sorted = v => ({ ...v, pairs: [...v.pairs].sort((a, b) => (a.room + a.key).localeCompare(b.room + b.key)) })
  assert.deepEqual(sorted(now), sorted(vector), '後台的回應改了，這一份要一起換，橋的測試才是拿真資料')
})

test('#5162 照節點讀不動任何人的已讀，也不回本人那一格，除非帶本人的簽章', { skip }, async () => {
  const w = await group()
  const before = await reads(w)
  const plain = await byNode(w, 0, { mark: true })
  assert.deepEqual(await reads(w), before)
  assert.ok(plain.views.every(v => !v.id.startsWith('u:')))
  const signed = await byNode(w, 0, {}, PHN, U1)
  assert.deepEqual(signed.views.map(v => v.id), [ME])
  assert.deepEqual(seenBy(signed, ME), (await single(w, null, 0, {}, U1, PHN)).messages)
  assert.deepEqual(await reads(w), before)
  assert.deepEqual((await w.e.call(PHN, null, 'room_read', { room: w.room, since: 0, by_node: true })).body, { error: 'not_member' })
})

async function strangersGetNothing(w) {
  const ask = async (node, user, x = {}) => { const r = await w.e.call(node, user, 'room_read', { room: w.room, since: 0, by_node: true, ...x }); return [r.status, r.body.error] }
  await w.rpc('asn_relay_dm_rooms_set', { p_user: U2, p_on: true })
  assert.deepEqual(await ask(Q2, U2), [403, 'not_member'])
  assert.deepEqual(await ask(Q2, U1), [403, 'not_member'], '別人的設備拿本人的簽章也不行')
}

test('#5162 不是成員讀不到：別的帳號、退出的、拿掉的設備', { skip }, async () => {
  const w = await group()
  await strangersGetNothing(w)
  await strangersGetNothing(await pair())
  await w.db.query(`update relay.room_members set left_at = now() where room_id = $1 and member = '${W1}~loose'`, [w.room])
  assert.deepEqual((await byNode(w, 0)).views.map(v => v.id), [AI1])
  await w.db.query('update relay.rooms set archived_at = now() where id = $1', [w.room])
  assert.equal((await w.e.call(W1, null, 'room_read', { room: w.room, since: 0, by_node: true })).status, 403)
})

test('#5162 沒帶起點、起點是壞的都拒絕，不當成從已讀開始', { skip }, async () => {
  const w = await group()
  for (const since of [undefined, null, -1, 'x', 1.5]) {
    const r = await w.e.call(W1, null, 'room_read', { room: w.room, since, by_node: true })
    assert.deepEqual([r.status, r.body.error], [400, 'bad_request'], String(since))
  }
})

test('#5162 開關關著：多帶 by_node 和沒帶逐字相同，列表也沒有多一欄', { skip }, async () => {
  const w = await group({ on: false })
  await single(w, 'p01', 0)
  const plain = await w.e.call(W1, null, 'room_read', { room: w.room, since: 0, as_agent: 'p01' })
  assert.deepEqual(await w.e.call(W1, null, 'room_read', { room: w.room, since: 0, as_agent: 'p01', by_node: true }), plain)
  assert.equal(plain.status, 200)
  assert.equal('views' in plain.body, false)
  const seen = async () => JSON.stringify(await w.e.call(W1, null, 'room_list'))
  const now = await seen()
  await w.db.exec(down)
  assert.equal(await seen(), now)
})

test('#5162 用過兩人對話再關回去：by_node 沒有作用，讀信與列表和沒有這張時逐字相同', { skip }, async () => {
  const w = await pair()
  await w.turn(false)
  const seen = async x => JSON.stringify([await w.e.call(W1, null, 'room_read', { room: w.room, since: 0, as_agent: 'p01', ...x }), await w.e.call(W1, null, 'room_list')])
  const now = await seen({ by_node: true })
  assert.equal(now, await seen({}))
  assert.doesNotMatch(now, /"views"|visible_from_seq/)
  await w.db.exec(down)
  assert.equal(await seen({}), now)
})

test('#5162 一般角色叫不動；重跑一樣、回復檔拿得乾淨、內容不認得就停', { skip }, async () => {
  assert.deepEqual(destructiveParts(mig), [])
  const { db } = await world()
  for (const [fn, args] of [[READ, `'${W1}', null, 'x', 0, 1`], ['relay.node_seats(text, text, uuid)', `'${W1}', 'x', null`]]) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal(await one(db, `select has_function_privilege('${role}', '${fn}', 'execute')`), false, `${role} ${fn}`)
      await db.exec(`set role ${role}`)
      await assert.rejects(db.query(`select ${fn.split('(')[0]}(${args})`), /permission denied/)
      await db.exec('reset role')
    }
  }
  const body = () => one(db, `select prosrc from pg_proc where oid = 'relay.pair_list(text, uuid)'::regprocedure`)
  const patched = await body()
  await db.exec(mig)
  assert.equal(await body(), patched)
  await db.exec(down)
  const prev = await body()
  assert.doesNotMatch(prev, /'visible_from_seq', m/)
  assert.equal(await one(db, `select count(*)::int from pg_proc where proname in ('asn_relay_node_read', 'node_seats')`), 0)
  await db.exec(down)
  await db.exec(mig)
  assert.equal(await body(), patched)
  await db.exec(down)
  const def = await one(db, `select pg_get_functiondef('relay.pair_list(text, uuid)'::regprocedure)`)
  await db.exec(def.replace("'read_seq', m.read_seq,", "'read_seq', coalesce(m.read_seq, 0),"))
  await assert.rejects(db.exec(mig), /內容和預期不同/)
})

test('#5162 還原驗證：不砍到同一號、起點取錯、讀到底沒說沒有了、拿別人的那一格來頂、不看是不是自己的成員，都要紅', { skip }, async () => {
  const cut = (from, to) => ({ mutate: { [FILE]: sql => { if (sql.split(from).length !== 2) throw new Error(`找不到要改壞的那一段：${from}`); return sql.replace(from, () => to) } } })
  const paged = async opts => {
    const w = await group(opts)
    const out = await byNode(w, 1, { limit: 1 })
    assert.equal(new Set(out.messages.map(m => m.seq)).size, 1)
    assert.equal(out.full, true)
  }
  await paged()
  await assert.rejects(paged(cut('where m.seq <= v_top', '')), { code: 'ERR_ASSERTION' })
  await assert.rejects(lateOnly(cut('m.seq > greatest(p_since, v_low)', 'm.seq > p_since')), { code: 'ERR_ASSERTION' })
  await assert.rejects(lateOnly(cut('v_top := v_last;', 'null;')), { code: 'ERR_ASSERTION' })
  await assert.rejects(namelessPeer(cut("and v_got->>'key' is distinct from s.id", 'and false')), { code: 'ERR_ASSERTION' })
  const start = async opts => sameAsAlone(await group(opts))
  await assert.rejects(start(cut("m.member like '~u:%', m.visible_from_seq", "m.member like '~u:%', 0::bigint")), { code: 'ERR_ASSERTION' })
  await assert.rejects(start(cut("and relay.room_member_is_mine(m.member, p_node, false, p_user, r.tenant_id, relay.node_tenant(p_node))", '')), { code: 'ERR_ASSERTION' })
})
