import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { migrationFiles } from '../tools/schema-lib.mjs'
import fs from 'node:fs'
import { dmFixture, one, all, U1, PHN, W1, P1, ME, AI1 } from './_dm_fixture.mjs'

closeAtEnd()
const API = migrationFiles().find(f => f.endsWith('_pair_api.sql'))
const V = JSON.parse(fs.readFileSync(new URL('../../shared/test-vectors/room-cursor.json', import.meta.url), 'utf8'))
const ROWS_PER_SPAN = 200
const LONG_AGO = '2020-01-01T00:00:00Z'
const who = { p_node: W1, p_label: 'p01', p_signed_user: null }
const { open, skip } = await dmFixture()

const isSeq = n => Number.isSafeInteger(n)
const fitsSql = e => (e.t === 'delivered' || e.t === 'ack') && (e.upto === undefined || isSeq(e.upto)) && (e.seqs ?? []).every(isSeq)
const storable = c => c.acked_ahead.every(([lo]) => lo > c.acked_seq + 1)
const ranges = spans => `{${spans.map(([lo, hi]) => `[${lo},${hi}]`).join(',')}}`
const seqsOf = spans => spans.flatMap(([lo, hi]) => Array.from({ length: Math.min(hi - lo + 1, ROWS_PER_SPAN) }, (_, i) => lo + i))

const SQL_CASES = V.cases.filter(c => storable(c.cursor))
const UNSTORABLE = V.cases.filter(c => !storable(c.cursor))

async function fillRoom(db, room, shape) {
  const todo = seqsOf(shape.todo), other = seqsOf(shape.other)
  await db.query('delete from relay.room_messages where room_id = $1', [room])
  await db.query('update relay.rooms set last_seq = $2 where id = $1', [room, shape.last_seq])
  const put = (seqs, identity, kind) => db.query(
    `insert into relay.room_messages (room_id, seq, from_member, from_identity, from_node, from_kind, trust, body)
     select $1, s, '~' || coalesce($3, 'sys'), $3, $4, $5, 'member', '第 ' || s || ' 則' from unnest($2::bigint[]) s`,
    [room, seqs, identity, identity === ME ? PHN : W1, kind])
  await put(todo, ME, 'human')
  await put(other.filter((_, i) => i % 2 === 0), AI1, 'ai')
  await put(other.filter((_, i) => i % 2 === 1), null, 'system')
}

const putCursor = (db, room, c) => db.query(
  `insert into relay.room_cursors (room_id, identity, node, delivered_seq, acked_seq, acked_ahead) values ($1, '${AI1}', '${W1}', $2, $3, $4::int8multirange)`,
  [room, c.delivered_seq, c.acked_seq, ranges(c.acked_ahead)])

async function startCase(s, c) {
  const { room } = await s.rpc('asn_relay_pair_open', { p_node: PHN, p_label: null, p_signed_user: U1, p_peer_person: false, p_peer_partner: P1, p_peer_node: null, p_peer_label: null })
  await s.db.query('delete from relay.room_cursors where room_id = $1', [room])
  await fillRoom(s.db, room, c.room)
  return room
}

async function runStep(s, room, step) {
  const e = step.event
  await s.db.query(`update relay.room_cursors set acked_at = $2, delivered_at = $2 where room_id = $1`, [room, LONG_AGO])
  const r = e.t === 'ack'
    ? await s.rpc('asn_relay_room_ack', { ...who, p_room: room, p_seqs: e.seqs ?? null, p_upto: e.upto ?? null })
    : await s.rpc('asn_relay_room_delivered', { ...who, p_room: room, p_upto: e.upto ?? null })
  const moved = (await all(s.db, `select acked_at <> $2 as acked, delivered_at <> $2 as delivered from relay.room_cursors where room_id = $1 and identity = '${AI1}'`, [room, LONG_AGO]))[0]
  if (r.error) return { got: { error: r.error }, moved }
  const { delivered_seq, acked_seq, acked_ahead } = r
  return { got: { ok: r.ok, cursor: { delivered_seq, acked_seq, acked_ahead }, moved } }
}

async function differences(s, cases) {
  const out = []
  let steps = 0, pendings = 0
  const cmp = (name, got, want) => {
    try { assert.deepEqual(got, want) } catch { out.push({ name, got, want }) }
  }
  for (const c of cases) {
    const room = await startCase(s, c)
    await putCursor(s.db, room, c.cursor)
    for (const [i, step] of c.steps.entries()) {
      const name = `${c.name} 第 ${i + 1} 步`
      if (step.room) await fillRoom(s.db, room, step.room)
      if (!fitsSql(step.event)) continue
      steps++
      const { got, moved } = await runStep(s, room, step)
      cmp(name, got, step.expect)
      if (got.error) cmp(`${name} 錯誤時書籤不動`, moved, { acked: false, delivered: false })
      if (!step.pending) continue
      pendings++
      const read = await s.rpc('asn_relay_pair_read', { ...who, p_room: room, p_since: null, p_limit: step.limit ?? null, p_tail: false, p_mark: null, p_pending: true })
      cmp(`${name} 待處理`, read.messages?.map(m => m.seq), step.pending)
    }
  }
  return { out, steps, pendings }
}

test('#6942 共用向量每一步餵給後台：書籤、有沒有動、待處理清單都跟 JS、Rust 那兩份一樣', { skip }, async () => {
  const s = await open()
  await s.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  const { out, steps, pendings } = await differences(s, SQL_CASES)
  assert.deepEqual(out, [])
  assert.ok(SQL_CASES.length >= 19 && steps >= 40 && pendings >= 28, JSON.stringify({ cases: SQL_CASES.length, steps, pendings }))
})

test('#6942 沒餵給後台的只有型別進不了函式的四步，其餘都有比到', () => {
  const left = V.cases.flatMap(c => c.steps.filter(st => !fitsSql(st.event)))
  assert.deepEqual(left.map(st => st.event), [{ t: 'ack', seqs: [1.5] }, { t: 'ack', seqs: ['2'] }, { t: 'ack', upto: 9007199254740992 }, { t: 'read', upto: 1 }])
  for (const st of left) assert.deepEqual(st.expect, { error: 'bad_request' })
})

test('#6942 已處理區段壓到水位以內的書籤，資料庫本來就存不進去', { skip }, async () => {
  assert.equal(UNSTORABLE.length, 1)
  const s = await open()
  await s.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  const room = await startCase(s, UNSTORABLE[0])
  await assert.rejects(putCursor(s.db, room, UNSTORABLE[0].cursor), /room_cursors_ahead_check/)
  assert.equal(await one(s.db, 'select count(*)::int from relay.room_cursors where room_id = $1', [room]), 0)
})

const swap = (from, to) => sql => {
  assert.equal(sql.split(from).length, 2, from)
  return sql.replace(from, () => to).match(/^create or replace function[\s\S]*?^\$function\$;$/gm).join('\n')
}
for (const [name, cut] of [
  ['自己寄的也擋水位', swap('and m.from_identity is distinct from p_identity and m.from_kind is distinct from', 'and m.from_kind is distinct from')],
  ['水位停在下一則、不跨過清掉的洞', swap('v_acked := greatest(c.acked_seq, coalesce(v_stop - 1, v_last));', 'v_acked := greatest(c.acked_seq, coalesce(v_stop - 1, upper(v_done) - 1));')],
  ['送達可以超過最後一號', swap('then least(p_delivered, v_last) end', 'then p_delivered end')],
  ['送達會倒退', swap('v_delivered := greatest(c.delivered_seq, case', 'v_delivered := greatest(case')],
  ['確認不存在的那號也記', swap('select m.seq from relay.room_messages m where m.room_id = p_room and m.seq = any(p_seqs)', 'select x from unnest(p_seqs) x')],
  ['待處理清單包含已經處理的', swap("and m.from_kind is distinct from 'system' and not (m.seq <@ c.acked_ahead))", "and m.from_kind is distinct from 'system')")],
  ['一次可以確認超過一百則', swap('coalesce(array_length(p_seqs, 1), 0) > 100', 'coalesce(array_length(p_seqs, 1), 0) > 1000')],
]) {
  test(`#6942 還原驗證：${name}，向量就對不上`, { skip }, async () => {
    const s = await open({ mutate: { [API]: cut } })
    await s.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
    assert.notDeepEqual((await differences(s, SQL_CASES)).out, [])
  })
}
