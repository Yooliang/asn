import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, get, phone, post, skip, world } from '../../../supabase/test/_retry_world.mjs'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const CLOUD = { as: 'key-cloud' }
const PARTNER = 'p_' + 'a'.repeat(20)
closeAtEnd()
let w, server, state, down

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
  assert.equal((await run('asn.py', 'roster')).status, 0)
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
const answer = async id => { const all = await w.ok('partner_ops', get(phone, { ids: id })); return (all.ops ?? all).find(o => o.id === id) }
const names = async () => (await w.db.query('select name from relay.roster where node = $1', [CLD])).rows.map(r => r.name)
const poll = async () => { const r = await run('poll.py', '--fast'); assert.equal(r.status, 0, r.out + r.err); return r }

test('從 ASN 問詳情：Muse 收信那一輪就回，讀不到的欄位不送', { skip }, async () => {
  const { id } = await ask('info')
  await poll()
  const got = await answer(id)
  assert.equal(got.status, 'ok', JSON.stringify(got))
  assert.deepEqual(got.result, { engine: 'muse', model: 'muse-spark', cwd: 'cloud', status: 'idle' })
})

test('改名前處理過的群組點名，改名後不會再來一次', { skip }, async () => {
  await w.db.exec(`update relay.nodes set launcher = '{"profiles":[],"cwd_allow":[]}' where id = '${CLD}'`)
  await w.ok('room_post', post(phone, { room: w.room, body: '@小雲 舊的事' }))
  assert.deepEqual(JSON.parse((await poll()).out).new.map(m => m.body), ['@小雲 舊的事'])
  const { id } = await ask('rename', { new_name: '小雨' })
  assert.deepEqual(JSON.parse((await poll()).out).new, [])
  assert.equal((await answer(id)).status, 'ok')
  assert.deepEqual(JSON.parse((await poll()).out).new, [])
  await w.db.exec(`update relay.nodes set launcher = null where id = '${CLD}'; update relay.partner_ops set done_at = done_at - interval '10 minutes' where done_at is not null`)
})

test('從 ASN 改名：還是同一位、群組裡也跟著改、下一次報到用新名字', { skip }, async () => {
  assert.equal((await w.call('partner_op', post(phone, { node: CLD, partner_id: PARTNER, op: 'rename', new_name: '小華' }))).body.error, 'no_launcher')
  await w.db.exec(`update relay.nodes set launcher = '{"profiles":[],"cwd_allow":[]}' where id = '${CLD}'`)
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
  await poll()
  const now = await w.db.query('select current_name from relay.partners where partner_id = $1', [PARTNER])
  assert.deepEqual(now.rows, [{ current_name: '小明' }])
  assert.deepEqual(await names(), ['小明'])
})

test('雲端夥伴做不到的（關閉、換模型）馬上說不行，不讓人等到逾時', { skip }, async () => {
  const { id } = await ask('close')
  await poll()
  const got = await answer(id)
  assert.equal(got.status, 'failed')
  assert.match(got.detail, /雲端夥伴/)
})
