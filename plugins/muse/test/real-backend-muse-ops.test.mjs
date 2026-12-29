import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildFriends } from '../../../app/ui/lib/roster/roster.mjs'
import { infoRows, menuItems } from '../../../app/ui/lib/partner/partner-ops.mjs'
import { partnerStateOf, rosterEntryReport } from '../../../app/ui/lib/partner/partner-state.mjs'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, U1, U2, get, phone, post, skip, world } from '../../../supabase/test/_retry_world.mjs'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const CLOUD = { as: 'key-cloud' }
const PARTNER = 'p_' + 'a'.repeat(20)
closeAtEnd()
let w, server, state, down
const heard = []

before(async () => {
  if (skip) return
  w = await world()
  keepUntilEnd(w.db)
  await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
  let turn = Promise.resolve()
  server = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const url = new URL(req.url, 'http://x')
    if (url.searchParams.get('action') === 'roster') heard.push(JSON.parse(Buffer.concat(parts)).agents[0].state_source)
    const real = () => w.handle(new Request('http://relay.test/relay' + url.search, { method: req.method,
      headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body: req.method === 'POST' ? Buffer.concat(parts) : undefined }))
    const reply = turn.then(() => (down === url.searchParams.get('action') ? new Response('{"error":"internal"}', { status: 500 }) : real()))
    turn = reply.catch(() => {})
    const r = await reply.catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }))
    res.writeHead(r.status, { 'content-type': 'application/json', connection: 'close' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  state = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-ops-'))
  assert.equal((await run('asn.py', 'partner_sync', '--partner-id', PARTNER)).status, 0)
  await beat()
  await w.ok('group_ai_add', post(phone, { room: w.room, keys: [`${CLD}~小雲`] }))
})
after(() => { server?.closeAllConnections(); server?.close(); if (state) fs.rmSync(state, { recursive: true, force: true }) })

const run = (file, ...args) => new Promise(done => {
  const env = { PATH: process.env.PATH, PYTHONIOENCODING: 'utf-8', ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_KEY: CLOUD.as,
    ASN_NODE_ID: CLD, ASN_STATE_DIR: state, ASN_AGENT_NAME: '小雲', ASN_MODEL: 'muse-spark', ASN_SUBSCRIPTION_STATUS_CMD: 'true' }
  const c = spawn('python3', [path.join(PLUGIN, file), ...args], { env })
  let out = '', err = ''
  c.stdout.on('data', x => (out += x)); c.stderr.on('data', x => (err += x))
  c.on('close', status => done({ status, out, err }))
})
const ask = (op, more = {}) => w.ok('partner_op', post(phone, { node: CLD, partner_id: PARTNER, op, ...more }))
const rename = (who, op = 'rename') => w.call('partner_op', post(who, { node: CLD, partner_id: PARTNER, op, new_name: '小雨' }))
const answer = async id => { const all = await w.ok('partner_ops', get(phone, { ids: id })); return (all.ops ?? all).find(o => o.id === id) }
const names = async () => (await w.db.query('select name from relay.roster where node = $1', [CLD])).rows.map(r => r.name)
const beat = async () => { const r = await run('asn.py', 'roster'); assert.equal(r.status, 0, r.out + r.err) }
const canDo = async () => {
  const machines = Object.fromEntries((await w.ok('launchers', get(phone))).machines.map(m => [m.node, m]))
  const friend = buildFriends((await w.ok('list', get(phone))).members, { selfNode: phone.as, selfName: '' }).find(f => f.node === CLD)
  return { friend, items: menuItems(friend, { signedIn: true, loaded: true, supported: true, asn: {}, machines }).filter(i => i.ok).map(i => i.key) }
}
const poll = async () => { const r = await run('poll.py', '--fast'); assert.equal(r.status, 0, r.out + r.err); return r }

test('還沒固定來收指令時，畫面不給按、後台也不收改名', { skip }, async () => {
  assert.deepEqual((await canDo()).items, [])
  assert.equal((await rename(phone)).body.error, 'no_launcher')
  await poll()
  await beat()
  assert.deepEqual((await canDo()).items, [], '只來過一次，不知道下次多久')
  const pulls = path.join(state, 'ops-pull.json')
  fs.writeFileSync(pulls, JSON.stringify(JSON.parse(fs.readFileSync(pulls, 'utf8')).map(at => at - 60)))
  await poll()
  await beat()
  assert.deepEqual((await canDo()).items, ['info', 'rename'])
})

test('不是主人的都不能看詳情、不能改名', { skip }, async () => {
  const guest = { as: 'key-guest', user: U2 }
  for (const op of ['info', 'rename']) {
    assert.equal((await rename(guest, op)).body.error, 'not_found', op)
    assert.equal((await rename({ as: phone.as }, op)).status, 401, op)
    assert.equal((await rename({ as: phone.as, user: U2 }, op)).body.error, 'forbidden', op)
  }
  await poll()
  assert.deepEqual(await names(), ['小雲'])
})

test('從 ASN 問詳情：Muse 收信那一輪就回，讀不到的欄位畫面寫讀不到', { skip }, async () => {
  const { id } = await ask('info')
  await poll()
  const got = await answer(id)
  assert.equal(got.status, 'ok', JSON.stringify(got))
  assert.deepEqual(got.result, { kind: 'cloud', engine: 'muse', model: 'muse-spark', status: 'idle' })
  const rows = Object.fromEntries(infoRows(got.result, (await canDo()).friend).map(r => [r.label, r.value]))
  assert.deepEqual([rows['模型'], rows['工作資料夾'], rows['開啟時間']], ['muse-spark', '讀不到', '讀不到'])
})

test('改名前處理過的群組點名，改名後不會再來一次', { skip }, async () => {
  await w.ok('room_post', post(phone, { room: w.room, body: '@小雲 舊的事' }))
  assert.deepEqual(JSON.parse((await poll()).out).new.map(m => m.body), ['@小雲 舊的事'])
  const { id } = await ask('rename', { new_name: '小雨' })
  assert.deepEqual(JSON.parse((await poll()).out).new, [])
  assert.equal((await answer(id)).status, 'ok')
  assert.deepEqual(JSON.parse((await poll()).out).new, [])
  await w.db.exec(`update relay.partner_ops set done_at = done_at - interval '10 minutes' where done_at is not null`)
})

test('額度用完：名單寫額度用完與哪天恢復，共用狀態也判得出是被額度擋住，不是閒著', { skip }, async () => {
  const quota = path.join(state, 'quota.json')
  fs.writeFileSync(quota, JSON.stringify({ used_pct: 100, resets_at: null, reset_day: '1/3', read_at: Date.now() / 1000 }))
  await beat()
  const entry = (await w.ok('list', get(phone))).members.find(m => m.id === CLD).agents[0]
  assert.deepEqual([entry.status, entry.detail], ['quota', '額度用完，1/3 重置'])
  assert.equal((await canDo()).friend.status, 'quota')
  const seen = partnerStateOf(rosterEntryReport({ ...entry, state_source: heard.at(-1) }, true), Date.now())
  assert.deepEqual([seen.state, seen.heldBy], ['held', 'quota'])
  fs.rmSync(quota)
  await beat()
  assert.equal((await canDo()).friend.status, 'busy', '回到原本在處理信的狀態')
})

test('從 ASN 改名：還是同一位、群組裡也跟著改、下一次報到用新名字', { skip }, async () => {
  const { id } = await ask('rename', { new_name: '小華' })
  await poll()
  assert.equal((await answer(id)).status, 'ok')
  const now = await w.db.query('select current_name from relay.partners where partner_id = $1', [PARTNER])
  assert.deepEqual(now.rows, [{ current_name: '小華' }])
  assert.deepEqual(await names(), ['小華'])
  assert.equal((await run('asn.py', 'roster')).status, 0)
  assert.deepEqual(await names(), ['小華'])
  await w.ok('room_post', post(phone, { room: w.room, body: '@小華 在嗎' }))
  const read = JSON.parse((await poll()).out)
  assert.deepEqual(read.new.map(m => [m.to_agent, m.body]), [['小華', '@小華 在嗎']])
})

test('改到一半 ASN 出錯：先說不確定，下一輪自己補登記', { skip }, async () => {
  const { id } = await ask('rename', { new_name: '小明' })
  down = 'partner_sync'
  await poll()
  down = ''
  assert.equal((await answer(id)).status, 'unconfirmed')
  const early = (await ask('info')).id
  await poll()
  assert.equal((await answer(early)).status, 'ok', '指令上寫的還是舊名字，也認得是自己')
  const now = await w.db.query('select current_name from relay.partners where partner_id = $1', [PARTNER])
  assert.deepEqual(now.rows, [{ current_name: '小明' }])
  assert.deepEqual(await names(), ['小明'])
})

test('雲端夥伴做不到的（關閉）馬上說不行，不讓人等到逾時', { skip }, async () => {
  assert.equal((await w.call('partner_op', post(phone, { node: CLD, partner_id: PARTNER, op: 'close' }))).body.error, 'no_launcher')
  await w.db.exec(`update relay.nodes set launcher = '{"profiles":[],"cwd_allow":[]}' where id = '${CLD}'`)
  const { id } = await ask('close')
  await poll()
  const got = await answer(id)
  assert.equal(got.status, 'failed')
  assert.match(got.detail, /雲端夥伴/)
})
test('後台給的提示：信和群組點名都分成提示和對方的話，提示有自己的額度那一行（#1917）', { skip }, async () => {
  await w.ok('send', post(phone, { to_node: CLD, to_agent: '小華', body: '這是對方說的' }))
  await w.ok('room_post', post(phone, { room: w.room, body: '@小華 群組裡說的' }))
  const got = JSON.parse((await poll()).out).new
  assert.equal(got.length, 2)
  const shown = async id => JSON.parse((await run('inbox.py', 'list', '--id', id)).out).result.messages[0]
  const [mail, room] = await Promise.all(got.map(m => shown(m.id)))
  assert.deepEqual([mail.body, room.body], ['這是對方說的', '@小華 群組裡說的'])
  for (const m of [mail, room]) {
    assert.match(m.asn_tips, /^\[ASN 提示 固定\][^]*在你這台的安全保管裡設好[^]*\[ASN 提示 變動\][^]*你自己：[^]*\[ASN 提示結束\]$/)
    assert.match(m.sender, /^寄件人：/)
  }
  assert.ok(room.asn_tips.includes('群組裡點名夥伴') && !mail.asn_tips.includes('群組裡點名夥伴'))
})

test('兩人對話打開後，信和群組點名從本機帳本來：提示照樣跟對方的話分開，沒有的那一版字會去要，回信就算做完（#1917、#5162）', { skip }, async () => {
  const { rows: [{ next }] } = await w.db.query(`insert into relay.mail_tip_texts (v, catalog) select v + 1, jsonb_set(jsonb_set(catalog, '{v}', to_jsonb(v + 1)), '{changing,acts,group}', '"新一版的群組提醒"') from relay.mail_tip_texts order by v desc limit 1 returning v as next`)
  const { error } = await w.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
  assert.equal(error ?? null, null)
  await poll()
  const nudge = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'mail-tips.json'), 'utf8')).changing.acts.nudge
  await w.ok('send', post(phone, { to_node: CLD, to_agent: '小華', body: `（侑良 傳送了一個震動）\n${nudge}`, expects_reply: true, as_person: true }))
  await w.ok('room_post', post(phone, { room: w.room, body: '@小華 從帳本來的' }))
  const got = JSON.parse((await poll()).out).new
  assert.equal(got.length, 2)
  assert.ok(!fs.readFileSync(path.join(state, 'inbox.jsonl'), 'utf8').includes('從帳本來的'), '不能又寫進舊信箱')
  const shown = async id => JSON.parse((await run('inbox.py', 'list', '--id', id)).out).result.messages[0]
  const [mail, room] = await Promise.all([got.find(m => !m.room), got.find(m => m.room)].map(m => shown(m.id)))
  assert.deepEqual([mail.body, room.body], ['（侑良 傳送了一個震動）', '@小華 從帳本來的'])
  assert.ok(mail.asn_tips.includes(nudge) && mail.asn_tips.includes(`第 ${next} 版`) && mail.asn_tips.includes('你自己：'), mail.asn_tips)
  assert.ok(room.asn_tips.includes('新一版的群組提醒'), room.asn_tips)
  assert.equal(mail.sender, '寄件人：小明（本人，帳號簽章已驗證，從「手機」寄出）')
  const { from_node } = got.find(m => !m.room)
  const sent = await run('asn.py', 'send', '--to-node', from_node, '--body', '收到', '--expects-reply', 'false', '--reply-to', mail.id)
  assert.equal(sent.status, 0, sent.out + sent.err)
  assert.equal((await shown(mail.id)).done, true)

  const { id } = await ask('rename', { new_name: '小雪' })
  const again = [...JSON.parse((await poll()).out).new, ...JSON.parse((await poll()).out).new]
  assert.equal((await answer(id)).status, 'ok')
  assert.deepEqual(again, [], '改名後不能又收一次')
  await w.ok('send', post(phone, { to_node: CLD, to_agent: '小雪', body: '改名後的信', as_person: true }))
  assert.deepEqual(JSON.parse((await poll()).out).new.map(m => m.body), ['改名後的信'])
})
