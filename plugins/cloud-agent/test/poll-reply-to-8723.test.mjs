import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, pollSource, tmp } from './_helpers.mjs'

const MAIL = '11111111-1111-4111-8111-111111111111'
const ROOM_MAIL = 'room:g1:5:cloudx~小真'

async function world(work) {
  const got = [], d = tmp()
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const p of req) raw += p
    got.push(JSON.parse(raw || '{}'))
    res.writeHead(200, { connection: 'close' })
    res.end(JSON.stringify({ id: '22222222-2222-4222-8222-222222222222' }))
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

test('#8723 poll.py send 帶群組點名的編號當來信編號：不寄出、結束碼 1，說要用 post 回在群組裡', async () => {
  await world(async (run, got) => {
    const r = await run('python3', 'poll.py', ['send', 'W/阿明', '--no-reply', ROOM_MAIL], '收到')
    assert.equal(r.status, 1, r.said)
    assert.equal(got.length, 0, '一封都沒有送到後台')
    assert.match(r.said, /群組/)
    assert.match(r.said, /python3 poll\.py post g1/)
  })
})

test('#8723 poll.py send 的來信編號不是信件編號：不寄出、結束碼 1（和 send.mjs 一樣擋）', async () => {
  await world(async (run, got) => {
    const py = await run('python3', 'poll.py', ['send', 'W/阿明', '--no-reply', 'abc'], '收到')
    assert.equal(py.status, 1, py.said)
    const js = await run(process.execPath, 'send.mjs', ['--to', 'W/阿明', '--body', '收到', '--no-reply', '--reply-to', 'abc'])
    assert.equal(js.status, 1, js.said)
    assert.equal(got.length, 0)
  })
})

test('#8723 poll.py send 帶真的信件編號照樣寄出，reply_to 照帶', async () => {
  await world(async (run, got) => {
    const r = await run('python3', 'poll.py', ['send', 'W/阿明', '--no-reply', MAIL.toUpperCase()], '收到')
    assert.equal(r.status, 0, r.said)
    assert.equal(got.length, 1)
    assert.equal(got[0].reply_to, MAIL.toUpperCase())
    assert.equal(got[0].to_agent, '阿明')
  })
})
