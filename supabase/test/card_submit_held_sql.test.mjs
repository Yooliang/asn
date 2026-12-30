import { closeAtEnd, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { guest, pc, phone, PID, post, skip, U1, U2, world } from './_retry_world.mjs'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'
import { cardSubmitView } from '../../app/ui/lib/rooms/card-submit.mjs'

closeAtEnd()
const F = '20261227520000_card_submit_held.sql'
const mig = readMigration(F), down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const fnOf = (sql, head) => { const i = sql.indexOf(`create or replace function ${head}(`); assert.ok(i >= 0, head); return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length) }
const HEADS = ['relay.card_requests_for', 'public.asn_relay_group_card_submit']

test('#8452 靜態：從最後一版改起；回復檔換回原樣、拿掉新函式；不搬資料', () => {
  for (const head of HEADS) {
    const before = migrationFiles().filter(f => f < F && readMigration(f).includes(`create or replace function ${head}(`)).at(-1)
    assert.equal(fnOf(down, head), fnOf(readMigration(before), head), head)
  }
  assert.ok(down.indexOf('drop function if exists relay.exec_card_free(text, text, uuid, integer);') > down.indexOf(HEADS[1]))
  assert.ok(mig.includes('revoke all on function relay.exec_card_free(text, text, uuid, integer) from public, anon, authenticated;'))
  assert.doesNotMatch(mig, /alter table|insert into|delete from/)
})

async function cards(exec) {
  const w = await world()
  const setExec = n => w.db.query('update relay.ai_cards set exec_cards = $1 where ai_partner = $2 and user_id = $3', [n, PID, U2])
  await setExec(exec)
  const { room } = w
  const ask = async summary => {
    const { seq } = await w.ok('room_post', post(guest, { room, body: `@p01 ${summary}` }))
    return { seq, ...(await w.ok('room_card_request', post(pc, { room, partner_id: PID, seq, summary }))), at: seq }
  }
  const submit = async (r, yes = true) => { const { status, body } = await w.call('group_card_submit', post(guest, { room, id: r.id, submit: yes })); return body.error ?? `${status} ${body.status}` }
  const boxes = async () => (await w.ok('room_read', { ...guest, method: 'GET', query: { room, since: '0', mark: '0' } })).my_card_requests.map(q => cardSubmitView(q)).map(v => [v.summary, v.use, v.canSubmit])
  const use = async (seq, kind = 'exec') => { const { body } = await w.call('room_card_use', post(pc, { room, partner_id: PID, seq, kind })); return body.error ?? body.remaining }
  return { ...w, setExec, ask, submit, boxes, use, moveTo: (r, col, v) => w.db.query(`update relay.room_card_requests set ${col} = $1 where id = $2`, [v, r.id]) }
}
const run = (name, exec, fn) => test(name, { skip }, async () => useThenClose(await cards(exec), fn))
const ONE = '1 張執行卡（送出後剩 0 張）', NONE = '1 張執行卡（目前沒有）'

run('#8452 只剩 1 張、AI 提了兩件：第一件送出後，第二件寫目前沒有、也送不出去；補卡後同一件可以再送', 1, async w => {
  const a = await w.ask('改標題'), b = await w.ask('部署')
  assert.deepEqual(await w.boxes(), [['改標題', ONE, true], ['部署', ONE, true]])
  assert.equal(await w.submit(a), '200 submitted')
  assert.deepEqual(await w.boxes(), [['部署', NONE, false]])
  assert.equal(await w.submit(b), 'card_empty')
  await w.ok('group_card_grant', post(phone, { room: w.room, member: `~u:${U2}`, ai: PID, kind: 'exec', count: 1 }))
  assert.deepEqual(await w.boxes(), [['部署', ONE, true]])
  assert.equal(await w.submit(b), '200 submitted')
  assert.deepEqual([await w.use(a.at), await w.use(b.at)], [1, 0], '兩件都扣得到')
})

run('#8452 AI 動手扣過卡就不再佔著：不重複扣', 2, async w => {
  const a = await w.ask('改標題'), b = await w.ask('部署'), c = await w.ask('備份')
  await w.submit(a)
  assert.equal(await w.use(a.at), 1)
  assert.deepEqual((await w.boxes())[0], ['部署', ONE, true])
  assert.deepEqual([await w.submit(b), await w.submit(c)], ['200 submitted', 'card_empty'])
})

run('#8452 AI 拿送出那一則的序號來扣，也算扣過', 1, async w => {
  const a = await w.ask('改標題')
  const { rows } = await w.submit(a).then(() => w.db.query('select decision_seq::int s from relay.room_card_requests where id = $1', [a.id]))
  assert.equal(await w.use(rows[0].s), 0)
  await w.setExec(1)
  assert.equal(await w.submit(await w.ask('部署')), '200 submitted')
})

run('#8452 按「先不要」的、還沒送出的、別人送出的、送給別位 AI 的，都不佔這一張', 1, async w => {
  const [a, b, c] = [await w.ask('改標題'), await w.ask('部署'), await w.ask('備份')]
  assert.equal(await w.submit(a, false), '200 cancelled')
  assert.equal(await w.submit(b), '200 submitted')
  assert.equal(await w.submit(c), 'card_empty')
  await w.moveTo(b, 'user_id', U1)
  assert.deepEqual(await w.boxes(), [['備份', ONE, true]])
  await w.moveTo(b, 'user_id', U2)
  assert.deepEqual(await w.boxes(), [['備份', NONE, false]])
  await w.moveTo(b, 'ai_partner', 'p_' + '2'.repeat(20))
  assert.equal(await w.submit(c), '200 submitted')
})

run('#8452 送出後一天 AI 都沒動手：那一張放回來可以用', 1, async w => {
  const a = await w.ask('改標題'), b = await w.ask('部署')
  await w.submit(a)
  await w.db.query("update relay.room_card_requests set decided_at = now() - interval '23 hours' where id = $1", [a.id])
  assert.equal(await w.submit(b), 'card_empty')
  await w.db.query("update relay.room_card_requests set decided_at = now() - interval '25 hours' where id = $1", [a.id])
  assert.equal(await w.submit(b), '200 submitted')
})
