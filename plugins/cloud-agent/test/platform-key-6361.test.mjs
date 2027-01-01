import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, doc, install, runNode, tmp } from './_helpers.mjs'

async function platformProxy(target) {
  const seen = []
  const server = http.createServer(async (req, res) => {
    seen.push(req.headers['x-relay-key'] ?? null)
    const chunks = []
    for await (const c of req) chunks.push(c)
    const { host, connection, 'content-length': _n, 'transfer-encoding': _t, ...headers } = req.headers
    const r = await fetch(target + req.url, { method: req.method, headers: { ...headers, 'x-relay-key': FAKE_KEY }, body: chunks.length ? Buffer.concat(chunks) : undefined })
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(await r.text())
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise(r => { server.closeAllConnections(); server.close(r) }) }
}

const world = async run => {
  const st = await startFakeRelay({ node: 'cloudx' })
  const px = await platformProxy(st.url)
  const d = tmp()
  try {
    install(d)
    const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: px.url, ASN_RELAY_ID: 'cloudx', ...extra })
    await run({ st, px, d, envOf, node: (args, extra) => runNode([path.join(d, args[0]), ...args.slice(1)], envOf(extra)) })
  } finally { await px.close(); await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
}
const SEND = ['send.mjs', '--to', 'W', '--body', '你好', '--no-reply']

test('#6361 金鑰由平台代帶：開關打開就不用本機金鑰，範本自己不送認證標頭，信寄得出去', () => world(async ({ st, px, node }) => {
  const r = await node(SEND, { ASN_RELAY_KEY_BY_PLATFORM: '1' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(st.sent.map(s => [s.to_node, s.body]), [['W', '你好']])
  assert.ok(px.seen.length > 0 && px.seen.every(k => k === null), '範本沒有自己送 x-relay-key')
  assert.ok(st.reqs.filter(q => q.action === 'send').every(q => q.key === FAKE_KEY), '後台收到的是平台帶的那把')
}))

test('#6361 本機剩著舊金鑰時以開關為準，不把舊的送出去', () => world(async ({ px, node }) => {
  const r = await node(SEND, { ASN_RELAY_KEY_BY_PLATFORM: '1', ASN_RELAY_KEY: 'old-leftover-value' })
  assert.equal(r.status, 0, r.stderr)
  assert.ok(px.seen.every(k => k === null))
}))

test('#6361 沒打開開關、也沒有金鑰：照舊停下來一個請求都不送，並說出開關怎麼設、不要另外申請', () => world(async ({ px, node }) => {
  for (const v of [undefined, '0', 'true']) {
    const r = await node(SEND, v === undefined ? {} : { ASN_RELAY_KEY_BY_PLATFORM: v })
    assert.equal(r.status, 2)
    assert.match(r.stderr, /ASN_RELAY_KEY_BY_PLATFORM=1/)
    assert.match(r.stderr, /不要再申請/)
  }
  assert.equal(px.seen.length, 0)
}))

test('#6361 開關打開時 claim.mjs 不會再申請一個新節點', () => world(async ({ st, px, d, node }) => {
  for (const args of [['claim.mjs', '--name', '小真', '--no-wait'], ['claim.mjs', '--join', 'abcdefgh1234', '--name', '小真']]) {
    const r = await node(args, { ASN_RELAY_KEY_BY_PLATFORM: '1' })
    assert.equal(r.status, 3, r.stderr)
  }
  assert.equal(px.seen.length, 0)
  assert.equal(st.reqs.length, 0)
  assert.ok(!fs.existsSync(path.join(d, 'claim.json')))
}))

test('#6361 技能文件第 1.2 節教這個開關，而且照文件的指令查得到節點代號', () => world(async ({ px }) => {
  const at = doc.indexOf('#### 金鑰由平台的網路密鑰代帶時')
  assert.ok(at > doc.indexOf('### 1.2 ') && at < doc.indexOf('### 1.4 '), '寫在第 1.2 節裡')
  const part = doc.slice(at, doc.indexOf('### 1.4 '))
  assert.match(part, /`ASN_RELAY_KEY_BY_PLATFORM=1`/)
  const script = /node -e "(fetch\([^\n]*action=whoami[^\n]*)"\n/.exec(part)?.[1]
  assert.ok(script && !script.includes('ASN_RELAY_KEY'), '指令不帶認證標頭')
  const r = await runNode(['-e', script], cleanEnv({ ASN_RELAY_URL: px.url }))
  assert.equal(r.stdout.trim(), 'cloudx', r.stderr)
}))
