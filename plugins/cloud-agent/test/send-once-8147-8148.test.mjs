import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, pollSource, tmp } from './_helpers.mjs'

const OK = { status: 200 }
const okBody = sent => JSON.stringify(sent.room ? { seq: 7, mentions: [], unmatched: ['沒這人'] } : { id: '11111111-1111-4111-8111-111111111111' })

async function world(replies, work) {
  const got = [], d = tmp()
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const p of req) raw += p
    if (/action=room_list/.test(req.url)) return res.end(JSON.stringify({ rooms: [{ id: 'g1', mine: [{ member: 'cloudx~小真' }] }] }))
    got.push(JSON.parse(raw))
    const r = replies[Math.min(got.length, replies.length) - 1]
    if (r.drop) return req.socket.destroy()
    res.writeHead(r.status, { connection: 'close' })
    res.end(r === OK ? okBody(got.at(-1)) : r.body)
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return 'k-test'") + '\n')
  const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: 'k-test', ASN_CLOUD_NAMES: '小真', PYTHONIOENCODING: 'utf-8' })
  const run = (cmd, file, args, input = '') => new Promise(done => {
    const c = spawn(cmd, [path.join(d, file), ...args], { env, windowsHide: true })
    let said = ''
    c.stdout.on('data', x => (said += x)); c.stderr.on('data', x => (said += x))
    c.on('close', status => done({ status, said }))
    c.stdin.on('error', () => {})
    c.stdin.end(input)
  })
  try { await work(run, got) } finally { server.closeAllConnections(); server.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

const SENDERS = {
  'send.mjs': run => run(process.execPath, 'send.mjs', ['--to', 'W/小明', '--body', '哈囉', '--no-reply']),
  'room.mjs post': run => run(process.execPath, 'room.mjs', ['post', '--room', 'g1', '--body', '哈囉']),
  'poll.py send': run => run('python3', 'poll.py', ['send', 'W/小明', '--no-reply'], '哈囉'),
  'poll.py post': run => run('python3', 'poll.py', ['post', 'g1'], '哈囉'),
}

for (const [name, send] of Object.entries(SENDERS)) {
  test(`${name}：閘道回錯、斷線就用同一個 client_id 再試；一直看不懂就說不確定`, async () => {
    await Promise.all([
      world([{ status: 502, body: 'Bad Gateway' }, { drop: true }, OK], async (run, got) => {
        const r = await send(run)
        assert.equal(r.status, 0, r.said)
        assert.equal(got.length, 3)
        assert.match(got[0].client_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
        assert.equal(new Set(got.map(b => b.client_id)).size, 1)
        assert.equal(/沒有點到 @沒這人/.test(r.said), name.endsWith('post'))
        if (name.endsWith('post')) assert.deepEqual(new Set(got.map(x => x.as_agent)), new Set(['小真']))
      }),
      ...['<html>blocked</html>', '', '[]', '{"ok":true}'].map(body => world([{ status: 200, body }], async (run, got) => {
        const r = await send(run)
        assert.equal(r.status, 4, r.said)
        assert.match(r.said, /不確定.*先問.*再重/)
        assert.doesNotMatch(r.said, /sent id|posted seq/)
        assert.equal(got.length, 4)
      })),
    ])
  })
}

test('收件人：節點/視窗、帳號位址兩支都收；poll.py 太長就不寄', async () => {
  await world([OK], async (run, got) => {
    for (const [to, node, agent] of [['W/小明', 'W', '小明'], ['phn7a1/u:e34ab07fd70d', 'phn7a1', 'u:e34ab07fd70d'], ['u:e34ab07fd70d', 'u:e34ab07fd70d', undefined]]) {
      assert.equal((await run('python3', 'poll.py', ['send', to, '--no-reply'], '嗨')).status, 0)
      assert.equal((await run(process.execPath, 'send.mjs', ['--to', to, '--body', '嗨', '--no-reply'])).status, 0)
      assert.deepEqual(got.splice(0).map(b => [b.to_node, b.to_agent]), [[node, agent], [node, agent]])
    }
    const long = await run('python3', 'poll.py', ['send', 'W', '--no-reply'], '長'.repeat(20001))
    assert.equal(long.status, 1)
    assert.match(long.said, /內文 20001 字，超過 20000 字，沒有送出/)
    assert.deepEqual(got, [])
  })
})
