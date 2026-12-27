import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { cleanEnv, install, pollSource, repoDir, runNode, runPython, tmp } from './_helpers.mjs'

const table = JSON.parse(fs.readFileSync(path.join(repoDir, 'supabase/functions/_shared/action_retry.json'), 'utf8')).must_have
const copyIn = (file, re) => JSON.parse(re.exec(fs.readFileSync(path.join(repoDir, file), 'utf8'))?.[1] ?? 'null')

test('#8391 雲端代理 Node、Python 與 Muse 認後台回應的欄位，跟 action_retry.json 是同一份', () => {
  assert.deepEqual(copyIn('plugins/cloud-agent/node/lib.mjs', /^export const MUST_HAVE = (\{.*\})$/m), table)
  assert.deepEqual(copyIn('plugins/cloud-agent/python/poll.py', /^MUST_HAVE = (\{.*\})$/m), table)
  assert.deepEqual(copyIn('plugins/muse/asn.py', /^MUST_HAVE = (\{.*\})$/m), table)
})

async function world(reply, work) {
  const d = tmp()
  const server = http.createServer(async (req, res) => {
    for await (const _ of req);
    const action = new URL(req.url, 'http://x').searchParams.get('action')
    res.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
    res.end(JSON.stringify(action === 'whoami' ? { node: 'cloudx' } : reply(action)))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return 'k-test'") + '\n')
  const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: 'k-test', ASN_CLOUD_NAMES: '小真', PYTHONIOENCODING: 'utf-8' })
  try { await work(d, env) } finally { server.closeAllConnections(); server.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

for (const blocked of [{ blocked: true }, {}, { rooms: 'x', messages: null }]) {
  test(`#8391 後台被擋下回 ${JSON.stringify(blocked)}：room.mjs list 與 poll.py 收信說沒有成功，不當成沒有群組、沒有信`, async () => {
    await world(() => blocked, async (d, env) => {
      const rooms = await runNode([path.join(d, 'room.mjs'), 'list'], env)
      assert.notEqual(rooms.status, 0, rooms.stdout + rooms.stderr)
      assert.match(rooms.stderr, /room_list 收到的不是 ASN 的回應/)
      const poll = await runPython([path.join(d, 'poll.py')], env)
      assert.equal(poll.status, 4, poll.stdout + poll.stderr)
      const said = JSON.parse(poll.stdout.trim().split('\n').at(-1))
      assert.deepEqual([said.status, said.error, said.new_count], [0, 'non_asn_response', 0])
    })
  })
}

test('#8391 後台照常回時兩邊照舊：空群組、空收件匣都是成功', async () => {
  await world(action => ({ room_list: { rooms: [] }, inbox: { messages: [] } })[action] ?? {}, async (d, env) => {
    const rooms = await runNode([path.join(d, 'room.mjs'), 'list'], env)
    assert.equal(rooms.status, 0, rooms.stderr)
    const poll = await runPython([path.join(d, 'poll.py')], env)
    assert.equal(poll.status, 0, poll.stdout + poll.stderr)
    assert.equal(JSON.parse(poll.stdout.trim().split('\n').at(-1)).status, 200)
  })
})

test('#8394 後台被擋下時 room.mjs read 與 poll.py 讀群組說沒有成功，不當成沒有新訊息；照常回空訊息是成功', async () => {
  await world(action => action === 'room_list' ? { rooms: [{ id: 'g1', mine: [{ member: 'n~小真' }] }] } : action === 'inbox' ? { messages: [] } : action === 'room_read' ? { blocked: true } : {}, async (d, env) => {
    const read = await runNode([path.join(d, 'room.mjs'), 'read', '--room', 'g1'], env)
    assert.notEqual(read.status, 0, read.stdout + read.stderr)
    assert.match(read.stderr, /room_read 收到的不是 ASN 的回應/)
    const poll = await runPython([path.join(d, 'poll.py')], env)
    assert.equal(poll.status, 4, poll.stdout + poll.stderr)
    assert.equal(JSON.parse(poll.stdout.trim().split('\n').at(-1)).error, 'non_asn_response')
  })
  await world(action => ({ room_list: { rooms: [{ id: 'g1', mine: [{ member: 'n~小真' }] }] }, room_read: { messages: [], last_seq: 0 }, inbox: { messages: [] } })[action] ?? {}, async (d, env) => {
    const read = await runNode([path.join(d, 'room.mjs'), 'read', '--room', 'g1'], env)
    assert.equal(read.status, 0, read.stdout + read.stderr)
  })
})
