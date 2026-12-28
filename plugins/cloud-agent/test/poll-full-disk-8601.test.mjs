import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, pollSource, tmp } from './_helpers.mjs'

const NO_FULL_DISK = process.platform === 'win32' ? '這個系統沒有單一檔案大小上限可以借用' : false
const A = 'aaaaaaaa-0000-4000-8000-000000000001', B = 'bbbbbbbb-0000-4000-8000-000000000002'
const LONG = '長信'.repeat(3000)

async function backend(work) {
  const mails = [{ id: A, trust: 'member', from_node: 'w9', from_agent: '阿明', body: '先到的短信', expects_reply: true }, { id: B, trust: 'member', from_node: 'w9', from_agent: '阿明', body: LONG, expects_reply: true }]
  const acked = new Set(), rooms = { rooms: [{ id: 'g1', name: '群', last_seq: 2, mine: [{ member: 'cloudx~小真', read_seq: 0 }] }] }
  const roomMsgs = [{ seq: 1, from: 'w9', from_name: '阿明', body: '群組短訊', at: new Date().toISOString(), for_me: true }, { seq: 2, from: 'w9', from_name: '阿明', body: LONG, at: new Date().toISOString(), for_me: true }]
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const p of req) raw += p
    const action = new URL(req.url, 'http://x').searchParams.get('action')
    if (action === 'ack') for (const id of JSON.parse(raw).ids) acked.add(id)
    const answer = { whoami: { node: 'cloudx' }, inbox: { messages: mails.filter(m => !acked.has(m.id)) }, room_list: rooms, room_read: { messages: roomMsgs, last_seq: 2 }, partner_claim: { partner_id: 'p1' }, partner_sync: { ok: true } }[action]
    res.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
    res.end(JSON.stringify(answer ?? { ok: true }))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  const d = tmp()
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return 'k-test'") + '\n')
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_ID: 'cloudx', ASN_CLOUD_NAMES: '小真', PYTHONIOENCODING: 'utf-8' })
    const poll = (kb = 0) => new Promise(res => {
      const c = kb
        ? spawn('bash', ['-c', `trap '' XFSZ; ulimit -f ${kb}; exec python3 "$0"`, path.join(d, 'poll.py')], { env })
        : spawn('python3', [path.join(d, 'poll.py')], { env })
      let stdout = '', stderr = ''
      c.stdout.on('data', x => (stdout += x)); c.stderr.on('data', x => (stderr += x))
      c.on('close', status => res({ status, stdout, stderr, summary: (() => { try { return JSON.parse(stdout.trim().split('\n').at(-1)) } catch { return null } })() }))
    })
    const lines = () => fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').split('\n').filter(Boolean)
    await work({ poll, lines, acked, mails, rooms })
  } finally { server.closeAllConnections(); server.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

test('#8601 poll.py 磁碟快滿、長信寫不進去：照樣印一行摘要、先到的那封照樣叫醒代理，收件匣裡沒有半封；清出空間後補收', { skip: NO_FULL_DISK }, async () => {
  await backend(async ({ poll, lines, acked, rooms }) => {
    rooms.rooms.length = 0
    const full = await poll(4)
    assert.doesNotMatch(full.stderr, /Traceback/, full.stderr)
    assert.ok(full.summary, `要印一行摘要：${full.stdout}${full.stderr}`)
    assert.equal(full.status, 4)
    assert.match(full.summary.error, /inbox write failed/)
    assert.deepEqual(full.summary.new.map(m => m.id), [A], '已經寫進去的那封要照樣報出來，代理才會被叫醒')
    assert.equal(full.summary.new_count, 1)
    for (const l of lines()) assert.doesNotThrow(() => JSON.parse(l), `收件匣裡不能留半封：${l.slice(0, 40)}`)
    assert.deepEqual(lines().map(l => JSON.parse(l).id), [A])
    assert.equal(acked.has(B), false, '寫不進去的不能跟後台說收到')
    const ok = await poll()
    assert.equal(ok.status, 0, ok.stdout + ok.stderr)
    assert.deepEqual(ok.summary.new.map(m => m.id), [B])
    assert.doesNotMatch(ok.stderr, /bad line/)
    assert.deepEqual(lines().map(l => JSON.parse(l).body), ['先到的短信', LONG])
    assert.ok(acked.has(A) && acked.has(B))
  })
})

test('#8601 poll.py 群組訊息寫不進去：摘要照印、游標停在寫不進去的那則前面，清出空間後補收那一則', { skip: NO_FULL_DISK }, async () => {
  await backend(async ({ poll, lines, acked, mails }) => {
    mails.length = 0
    const full = await poll(4)
    assert.doesNotMatch(full.stderr, /Traceback/, full.stderr)
    assert.ok(full.summary, `要印一行摘要：${full.stdout}${full.stderr}`)
    assert.equal(full.status, 4)
    assert.match(full.summary.error, /inbox write failed/)
    assert.deepEqual(full.summary.new.map(m => m.id), ['room:g1:1:cloudx~小真'])
    for (const l of lines()) assert.doesNotThrow(() => JSON.parse(l))
    const ok = await poll()
    assert.equal(ok.status, 0, ok.stdout + ok.stderr)
    assert.deepEqual(ok.summary.new.map(m => m.id), ['room:g1:2:cloudx~小真'])
    assert.deepEqual(lines().map(l => JSON.parse(l).body), ['群組短訊', LONG])
    assert.equal(acked.size, 0)
  })
})
