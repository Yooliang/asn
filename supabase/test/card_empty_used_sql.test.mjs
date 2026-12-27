import { closeAtEnd, useThenClose } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { guest, pc, phone, PID, post, skip, U2, world } from './_retry_world.mjs'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'

closeAtEnd()
const F = '20261227550000_card_empty_used.sql'
const mig = readMigration(F), down = readMigration(`../rollback/${F.replace('.sql', '_down.sql')}`)
const fnOf = (sql, head) => { const i = sql.indexOf(`create or replace function ${head}(`); assert.ok(i >= 0, head); return sql.slice(i, sql.indexOf('$function$;', i) + '$function$;'.length) }

test('#8465 靜態：從最後一版改起；回復檔換回原樣、拿掉新欄位；不搬資料', () => {
  for (const head of ['public.asn_relay_room_card_request', 'public.asn_relay_group_card_empty_list']) {
    const before = migrationFiles().filter(f => f < F && readMigration(f).includes(`create or replace function ${head}(`)).at(-1)
    assert.equal(fnOf(down, head), fnOf(readMigration(before), head), head)
    assert.match(mig, new RegExp(`grant execute on function ${head.replace('.', '\\.')}\\([^)]*\\) to service_role;`))
  }
  assert.ok(down.includes('drop column if exists exec_blocked_at;'))
  assert.doesNotMatch(mig, /insert into relay\.ai_cards|delete from/)
})

async function collab(ask, exec) {
  const w = await world()
  const set = (a, e) => w.db.query('update relay.ai_cards set ask_cards = $1, exec_cards = $2 where ai_partner = $3 and user_id = $4', [a, e, PID, U2])
  await w.db.exec('delete from relay.room_card_log; delete from relay.room_wakes')
  await set(ask, exec)
  const list = async () => (await w.ok('group_card_empty_list', post(phone, {}))).rows
  const say = async text => (await w.ok('room_post', post(guest, { room: w.room, body: `@p01 ${text}` }))).seq
  const ask1 = async seq => { const r = await w.call('room_card_request', post(pc, { room: w.room, partner_id: PID, seq, summary: '改標題' })); return r.body.error ?? r.body.status }
  const use = async (seq, kind) => (await w.ok('room_card_use', post(pc, { room: w.room, partner_id: PID, seq, kind }))).remaining
  return { ...w, set, list, say, request: ask1, use, kinds: async () => (await list()).map(r => r.empty) }
}
const run = (name, ask, exec, fn) => test(name, { skip }, async () => useThenClose(await collab(ask, exec), fn))

run('#8465 邀請時給 0 張執行卡、一張都沒用過也沒被擋過：不列；AI 想幫他動手被擋了才列', 5, 0, async w => {
  assert.deepEqual(await w.kinds(), [])
  const seq = await w.say('改標題')
  assert.deepEqual(await w.kinds(), [], '問一句只用到詢問卡')
  assert.equal(await w.request(seq), 'card_empty')
  const [row] = await w.list()
  assert.deepEqual([row.empty, row.ask, row.exec], [['exec'], 4, 0])
  assert.ok(Date.now() - Date.parse(row.empty_at) < 60_000, row.empty_at)
  await w.ok('group_card_grant', post(phone, { room: w.room, member: row.member, ai: PID, kind: 'exec', count: 1 }))
  assert.deepEqual(await w.kinds(), [], '補完就不在清單上')
  assert.equal(await w.request(seq), 'pending', '被擋過的那一句補卡後可以再請')
})

run('#8465 用完的照舊列；兩種都是 0 時只寫真的用完或被擋的那一種', 1, 0, async w => {
  await w.say('在嗎')
  assert.deepEqual(await w.kinds(), [['ask']])
  assert.equal(await w.request(await w.say('改標題')), 'card_empty')
  assert.deepEqual(await w.kinds(), [['ask', 'exec']])
})

run('#8465 詢問卡本來就 0 張、點名被擋的：列', 0, 3, async w => {
  assert.deepEqual(await w.kinds(), [])
  await w.say('在嗎')
  assert.deepEqual(await w.kinds(), [['ask']])
})

run('#8465 主人只是補卡或把張數設成 0，不算用過', 5, 1, async w => {
  const { member } = (await w.ok('group_card_find', post(phone, { q: '小美' }))).people[0].cards[0]
  await w.ok('group_card_grant', post(phone, { room: w.room, member, ai: PID, kind: 'exec', count: 2 }))
  await w.ok('group_card_grant', post(phone, { room: w.room, member, ai: PID, kind: 'exec', count: 0, set: true }))
  assert.deepEqual(await w.kinds(), [])
})

run('#8465 執行卡用完的：時間是用完那一刻', 5, 1, async w => {
  const seq = await w.say('改標題')
  assert.equal(await w.use(seq, 'exec'), 0)
  const at = (await w.db.query("select at from relay.room_card_log where card = 'exec' and action = 'use'")).rows[0].at
  const [row] = await w.list()
  assert.deepEqual([row.empty, Date.parse(row.empty_at)], [['exec'], new Date(at).getTime()])
})
