import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { sha } from '../../../supabase/test/_relay_entry.mjs'
import { NEW, guest, pc, phone, post, skip, U1, world } from '../../../supabase/test/_retry_world.mjs'
import { doc, runNode, runPython, tmp } from './_helpers.mjs'
import { stateOf, until } from './_ledger-world.mjs'
import { clientOf, joinCloud, MUSE, NAME, serve, setUp } from './_real-clients.mjs'

closeAtEnd()

const U3 = '33333333-3333-4333-8333-333333333333', T3 = 'aaaaaaaa-0000-4000-8000-000000000003', P2 = 'p_' + '2'.repeat(20)
const third = { as: 'key-g3', user: U3 }, other = { as: 'key-new' }
const SPEAKERS = [[guest, '第一位小美', '小美'], [third, '第二位小美', '小美（2）'], [pc, '工作機的 p01', 'p01（工作機）', 'p01'], [other, '新電腦的 p01', 'p01（新電腦）', 'p01']]

async function twins() {
  const w = await world()
  keepUntilEnd(w.db)
  await w.db.exec(`insert into auth.users(id, email) values ('${U3}', 'c@x.y'); insert into relay.tenants(id, owner_user, owner_name) values ('${T3}', '${U3}', '小美');
    insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, last_seen_at, created_via) values ('gst7e8', '小美的平板', '${sha('key-g3')}', 'bell-g3', 'member', '${T3}', '${U3}', 'active', '平板', 'android', now(), 'login-device');
    insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P2}', 'aaaaaaaa-0000-4000-8000-000000000001', '${NEW}', 'p01');
    insert into relay.roster(node, name, engine, seen_at, partner_id) values ('${NEW}', 'p01', 'claude', now(), '${P2}');`)
  await w.ok('group_ai_add', post(phone, { room: w.room, keys: [`${NEW}~p01`] }))
  const { code } = await w.ok('group_invite_create', post(phone, { kind: 'room', room: w.room, consent: true, ask_cards: 5, exec_cards: 2 }))
  await w.ok('group_invite_accept', post(third, { code }))
  return { ...w, claim: await joinCloud(w) }
}

async function received(client, count) {
  return await until(async () => {
    await client.round()
    const mails = (await client.list()).filter(m => m.room)
    return mails.length >= count && mails
  }, '群組點名都收到', 20_000)
}

async function with4(name, { ledger, reword }, work) {
  const w = await twins(), d = tmp(), relay = await serve(w, reword)
  let client
  try {
    if (ledger) assert.equal((await w.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })).error ?? null, null)
    const env = setUp(d, relay.url, w.claim)
    client = clientOf(name, env, d)
    if (ledger) await until(async () => { await client.round(); return stateOf(d, w.room) }, '帳本打開', 20_000)
    for (const [who, body, , as_agent] of SPEAKERS) await w.ok('room_post', post(who, { room: w.room, body: `@${NAME} ${body}`, ...(as_agent ? { as_agent } : {}) }))
    const mails = await received(client, SPEAKERS.length)
    await work({ w, d, env, mails, by: Object.fromEntries(mails.map(m => [m.body.replace(`@${NAME} `, ''), m])) })
  } finally { await client?.stop(); relay.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

const POST = {
  'recv.mjs': (d, env, room, body) => runNode([path.join(d, 'room.mjs'), 'post', '--room', room, '--body', body], env),
  Muse: (d, env, room, body) => runPython([path.join(MUSE, 'asn.py'), 'room_post', '--room', room, '--body', body], env),
}

test('自動檢查那一步裝了 pglite，下面幾支沒有被略過', { skip: process.env.CI ? false : '只在自動檢查時看' }, () => assert.equal(skip, false))

for (const name of ['recv.mjs', 'poll.py', 'Muse']) for (const ledger of [false, true]) {
  test(`#8713 ${name}${ledger ? '（本機帳本）' : ''} 對真的後台：同名的兩位看到兩個名字，照抄去點名叫到對的那位`, { skip }, async () => {
    await with4(name, { ledger }, async ({ w, d, env, mails, by }) => {
      for (const [, body, label] of SPEAKERS) assert.equal(by[body]?.from_agent, label, body)
      for (const m of mails) assert.match(m.id, new RegExp(`^room:${w.room}:${m.seq}:[^（）]+~${NAME}$`), '編號不帶顯示用的名字，才不會收兩次')
      for (const [, body] of SPEAKERS) {
        const r = await (POST[name] ?? POST['recv.mjs'])(d, env, w.room, `@${by[body].from_agent} 收到`)
        assert.equal(r.status, 0, r.stdout + r.stderr)
        const { rows } = await w.db.query('select mentions, (select from_member from relay.room_messages q where q.room_id = m.room_id and q.seq = $2) as asker from relay.room_messages m where room_id = $1 order by seq desc limit 1', [w.room, by[body].seq])
        assert.deepEqual(rows[0].mentions, [rows[0].asker], `${body}：${r.stdout}`)
      }
      if (name !== 'recv.mjs') return
      const read = (await runNode([path.join(d, 'room.mjs'), 'read', '--room', w.room, '--tail'], env)).stdout
      for (const [, body, label] of SPEAKERS) assert.match(read, new RegExp(`來源=[^\\s]+/${label} >>>\\n@${NAME} ${body}\\n`), read)
    })
  })

  test(`#8713 ${name}${ledger ? '（本機帳本）' : ''}：舊後台沒給這一欄、或給空的、給錯格式，照舊用原本的名字`, { skip }, async () => {
    const odd = [undefined, '', ' ', 7]
    const reword = text => JSON.stringify(JSON.parse(text, (_, m) => {
      const at = m?.from_display_label === undefined ? -1 : SPEAKERS.findIndex(([, body]) => m.body?.endsWith(` ${body}`))
      return at < 0 ? m : { ...m, from_display_label: odd[at] }
    }))
    await with4(name, { ledger, reword }, async ({ d, env, w, by }) => {
      assert.deepEqual(SPEAKERS.map(([, body]) => by[body]?.from_agent), ['小美', '小美', 'p01', 'p01'])
      if (name !== 'recv.mjs') return
      const read = (await runNode([path.join(d, 'room.mjs'), 'read', '--room', w.room, '--tail'], env)).stdout
      for (const [, body, label] of SPEAKERS) assert.match(read, new RegExp(`/${label.replace(/（.*/, '')} >>>\\n@${NAME} ${body}\\n`), read)
    })
  })
}

test('#8713 文件寫明點名要照抄哪一個名字', () => {
  assert.match(doc, /"from_name":"小明","from_display_label":"小明（2）"/)
  assert.match(doc, /\*\*要點名就整個照抄\*\*/)
})
