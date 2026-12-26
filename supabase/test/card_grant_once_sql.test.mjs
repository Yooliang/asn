import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { changedTables, snapshot } from './_relay_entry.mjs'
import { guest, id, phone, PID, post, skip, U2, world } from './_retry_world.mjs'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'
import { COLLAB_TEXT, createCollab, newCollabState } from '../../app/ui/lib/rooms/collab.mjs'

closeAtEnd()
const F = '20261226491000_card_grant_once.sql'
const PREV = '20261222510000_card_grant_key.sql'
const mig = readMigration(F)
const down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const FN = 'public.asn_relay_group_card_grant'
const SIG = `${FN}(uuid, text, text, text, text, text, integer, integer, boolean, integer, integer`
const fnOf = sql => {
  const i = sql.indexOf(`create or replace function ${FN}(`)
  assert.ok(i >= 0)
  return sql.slice(i, sql.indexOf('$function$;', sql.indexOf('$function$', i) + 10) + '$function$;'.length)
}

test('#8149 靜態：編號是最後一個選填參數；權限只給 service_role；回復檔換回上一版並拿掉欄位', () => {
  assert.equal(migrationFiles().filter(f => f.startsWith(F.slice(0, 14))).length, 1)
  assert.equal(migrationFiles().filter(f => f < F && readMigration(f).includes(`create or replace function ${FN}(`)).at(-1), PREV)
  assert.equal(fnOf(down), fnOf(readMigration(PREV)))
  assert.ok(fnOf(mig).includes('p_exec_default integer, p_client_id uuid default null)'))
  assert.ok(mig.includes(`drop function if exists ${SIG});`) && down.includes(`drop function if exists ${SIG}, uuid);`))
  for (const [sql, sig] of [[mig, `${SIG}, uuid)`], [down, `${SIG})`]]) {
    assert.ok(sql.includes(`revoke all on function ${sig} from public, anon, authenticated;`))
    assert.ok(sql.includes(`grant execute on function ${sig} to service_role;`))
    assert.match(sql, /^begin;$/m)
    assert.match(sql, /^commit;$/m)
    assert.doesNotMatch(sql, /--/)
  }
  assert.ok(down.includes('drop column if exists client_id;'))
})

const cardsOf = async w => (await w.db.query('select ask_cards, exec_cards from relay.ai_cards where ai_partner = $1 and user_id = $2', [PID, U2])).rows.map(r => [r.ask_cards, r.exec_cards])[0]
const lines = async w => (await w.db.query("select body from relay.room_messages where room_id = $1 and from_kind = 'system' and body like '%補了%' order by seq", [w.room])).rows.map(r => r.body)
const line = (n, kind = '詢問卡') => `小明 幫 小美 補了 ${n} 張${kind}，給 p01 用。`
const grantBody = (w, extra = {}) => ({ room: w.room, member: `~u:${U2}`, ai: PID, kind: 'ask', count: 5, ...extra })

async function collabPage(w) {
  const lose = { reply: false, request: false }
  const api = { act: async (action, body) => {
    const grant = action === 'group_card_grant'
    if (grant && lose.request) { lose.request = false; throw new Error('連線失敗：x') }
    const r = await w.call(action, post(phone, body))
    if (grant && lose.reply) { lose.reply = false; throw new Error('連線失敗：x') }
    if (r.status !== 200) throw new Error(`${action} HTTP ${r.status} ${r.body.error}`)
    return r.body
  } }
  const state = newCollabState()
  const flow = createCollab({ state, api, log: () => {} })
  await flow.load()
  await flow.find('小美')
  return { state, flow, lose, open: () => flow.openGrant(state.found[0]) }
}

test('#8149 協作頁補卡做完但回應斷掉：重按幾次都只補一次，群組只有一行；再開一次框照樣加得上去', { skip }, async () => {
  const w = await world()
  const p = await collabPage(w)
  p.open()
  p.flow.setGrant('count', 5)
  for (let i = 0; i < 2; i++) {
    p.lose.reply = true
    assert.equal(await p.flow.submitGrant(), false)
    assert.match(p.state.grant.error, /網路/)
  }
  assert.equal(await p.flow.submitGrant(), true)
  assert.equal(p.state.grantMsg, COLLAB_TEXT.grantOk('小美', 'p01', 'ask', 5))
  assert.deepEqual(await cardsOf(w), [10, 2])
  assert.deepEqual(await lines(w), [line(5)])
  p.open()
  p.flow.setGrant('count', 5)
  assert.equal(await p.flow.submitGrant(), true)
  assert.deepEqual(await cardsOf(w), [15, 2])
  assert.deepEqual(await lines(w), [line(5), line(5)])
})

test('#8149 第一次根本沒送到：再按一次就補上，只有一次', { skip }, async () => {
  const w = await world()
  const p = await collabPage(w)
  p.open()
  p.flow.setGrant('count', 5)
  p.lose.request = true
  assert.equal(await p.flow.submitGrant(), false)
  assert.equal(await p.flow.submitGrant(), true)
  assert.deepEqual(await cardsOf(w), [10, 2])
  assert.deepEqual(await lines(w), [line(5)])
})

test('#8149 回應斷掉後改了種類或張數再按：不再補，畫面說實際補了什麼', { skip }, async () => {
  const w = await world()
  for (const [i, [field, value]] of [['kind', 'exec'], ['count', 3]].entries()) {
    const p = await collabPage(w)
    p.open()
    p.flow.setGrant('count', 5)
    p.lose.reply = true
    assert.equal(await p.flow.submitGrant(), false)
    p.flow.setGrant(field, value)
    assert.equal(await p.flow.submitGrant(), true)
    assert.equal(p.state.grantMsg, COLLAB_TEXT.grantBefore('小美', 'p01', 'ask', 5))
    assert.deepEqual(await cardsOf(w), [10 + 5 * i, 2])
  }
})

test('#8149 同一個編號連送兩次：第二次回第一次的剩餘張數，不改任何表、不敲門鈴；補到上限也一樣', { skip }, async () => {
  const w = await world()
  const req = post(phone, grantBody(w, { count: 94, client_id: id(700) }))
  const first = await w.call('group_card_grant', req)
  assert.deepEqual([first.status, first.body.remaining], [200, 99])
  assert.ok(first.sent.length > 0)
  const once = await snapshot(w.db)
  const again = await w.call('group_card_grant', req)
  assert.deepEqual([again.status, again.body, again.sent], [200, { remaining: 99, repeat: true, kind: 'ask', count: 94 }, []])
  assert.deepEqual(changedTables(once, await snapshot(w.db)), [])
})

test('#8149 沒帶編號的舊版照舊每次都加；編號只認同一個人補的', { skip }, async () => {
  const w = await world()
  for (const left of [10, 15]) assert.equal((await w.ok('group_card_grant', post(phone, grantBody(w)))).remaining, left)
  await w.ok('group_card_grant', post(phone, grantBody(w, { client_id: id(700) })))
  const other = await w.call('group_card_grant', post(guest, grantBody(w, { client_id: id(700) })))
  assert.notEqual(other.status, 200)
  assert.equal(other.body.repeat, undefined)
  assert.deepEqual(await cardsOf(w), [20, 2])
})

test('#8149 回復檔：套回去之後沒帶編號的照舊能補，欄位與新簽名都拿掉；再套一次又認得編號', { skip }, async () => {
  const w = await world()
  await w.db.exec(down)
  assert.equal((await w.rpc('asn_relay_group_card_grant', {
    p_user: phone.user, p_node: 'phn7a1', p_room: w.room, p_member: `~u:${U2}`, p_ai_partner: PID, p_kind: 'ask', p_count: 5,
    p_max: 99, p_set: false, p_ask_default: 10, p_exec_default: 3,
  })).data.remaining, 10)
  const shape = async () => (await w.db.query(`select (select count(*)::int from information_schema.columns where table_schema = 'relay' and table_name = 'room_card_log' and column_name = 'client_id') col,
    (select string_agg(pronargs::text, ',') from pg_proc where proname = 'asn_relay_group_card_grant') args`)).rows[0]
  assert.deepEqual(await shape(), { col: 0, args: '11' })
  await w.db.exec(mig)
  assert.deepEqual(await shape(), { col: 1, args: '12' })
  for (let i = 0; i < 2; i++) assert.equal((await w.ok('group_card_grant', post(phone, grantBody(w, { client_id: id(701) })))).remaining, 15)
})
