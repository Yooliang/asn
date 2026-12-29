import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, phone, post, skip, U1, world } from '../../../supabase/test/_retry_world.mjs'
import { tmp } from './_helpers.mjs'
import { linesOf, stateOf, until } from './_ledger-world.mjs'
import { clientOf, joinCloud, NAME, serve, setUp } from './_real-clients.mjs'

closeAtEnd()

test('自動檢查那一步裝了 pglite，下面幾支沒有被略過', { skip: process.env.CI ? false : '只在自動檢查時看' }, () => assert.equal(skip, false))

for (const name of ['recv.mjs', 'poll.py', 'Muse']) {
  test(`#5162 ${name} 對真的後台：開關打開後，一對一與群組點名都從帳本收，認領、做完後台看得到；關回去照舊收`, { skip }, async () => {
    const w = await world(), d = tmp(), relay = await serve(w)
    keepUntilEnd(w.db)
    let client
    try {
      const claim = await joinCloud(w)
      const { error } = await w.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
      assert.equal(error ?? null, null)
      const env = setUp(d, relay.url, claim)
      const mail = body => w.ok('send', post(phone, { to_node: CLD, to_agent: NAME, body, expects_reply: true, as_person: true }))
      client = clientOf(name, env, d)
      await until(async () => { await client.round(); return stateOf(d, w.room) }, '帳本打開', 20_000)
      await mail('一對一')
      await w.ok('room_post', post(phone, { room: w.room, body: `@${NAME} 群組點名` }))
      const got = await until(async () => { await client.round(); const l = await client.list(); return l.length >= 2 && l }, '兩封都到', 20_000)
      assert.deepEqual(got.map(m => m.body).sort(), [`@${NAME} 群組點名`, '一對一'].sort())
      assert.deepEqual(linesOf(path.join(d, 'inbox.jsonl')), [], '沒有另存一份舊信箱')
      const seats = Object.keys(stateOf(d, w.room).seats)
      assert.deepEqual(seats, [`p:${claim.partner_id}`], '群組成員用後台給的身分入座')
      const one = got.find(m => m.body === '一對一')
      await client.claim(one.id)
      await client.done(one.id)
      const acked = async () => (await w.db.query(`select c.acked_seq::int n from relay.room_cursors c where c.node = $1 and c.identity = $2`, [CLD, `p:${claim.partner_id}`])).rows[0]?.n
      await until(async () => { await client.round(); return (await acked()) === 1 }, '後台知道做完了', 20_000)
      assert.deepEqual((await client.list()).map(m => m.body), [`@${NAME} 群組點名`])
      await w.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: false })
      await mail('關回去')
      await until(async () => { await client.round(); return (await client.list()).some(m => m.body === '關回去') }, '照舊收', 20_000)
      assert.equal(relay.asked.filter(q => q.action === 'room_list' && q.brief !== '1').length > 0, name !== 'recv.mjs', '收信常駐那支只問精簡版')
    } finally { await client?.stop(); relay.close(); fs.rmSync(d, { recursive: true, force: true }) }
  })
}
