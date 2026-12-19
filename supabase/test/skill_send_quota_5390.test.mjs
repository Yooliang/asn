import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const doc = fs.readFileSync(path.join(here, '../../site_official/public/skill/asn-cloud-agent.md'), 'utf8').replace(/\r\n/g, '\n')

function block(name) {
  for (const m of doc.matchAll(/```js\n([\s\S]*?)\n```/g)) {
    if (new RegExp(`^// ${name.replace('.', '\\.')}`).test(m[1])) return m[1] + '\n'
  }
  throw new Error(`文件裡找不到 ${name}`)
}

const UUID = '11111111-1111-4111-8111-111111111111'

async function sendWith(recipientQuota) {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(recipientQuota === undefined ? { id: UUID } : { id: UUID, recipient_quota: recipientQuota }))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-send-quota-'))
  try {
    fs.writeFileSync(path.join(dir, 'lib.mjs'), block('lib.mjs'))
    fs.writeFileSync(path.join(dir, 'send.mjs'), block('send.mjs'))
    const env = { PATH: process.env.PATH, HOME: dir, ASN_CLOUD_HOME: dir, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_ID: 'cloudq', ASN_RELAY_KEY: 'k-test' }
    return await new Promise(res => {
      const c = spawn(process.execPath, [path.join(dir, 'send.mjs'), '--to', 'W/小明', '--body', 'hi', '--no-reply'], { env })
      let stdout = '', stderr = ''
      c.stdout.on('data', x => (stdout += x)); c.stderr.on('data', x => (stderr += x))
      c.on('close', status => res({ status, lines: stdout.split('\n').filter(Boolean), stderr }))
    })
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('#5390 雲端範本 send.mjs：對方額度用完時第二行印提醒與台北時間', async () => {
  const r = await sendWith({ state: 'exhausted', window: 'five_hour', resets_at: '2026-12-19T16:05:09Z', read_at: null })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.lines.length, 2)
  assert.match(r.lines[0], /^sent id=11111111-1111-4111-8111-111111111111 /)
  assert.equal(r.lines[1], '提醒：這封信已寄出，但對方額度可能不夠、已經停止回應。預計台北時間 2026/12/20 00:05:09 重置。')
})

test('#5390 雲端範本 send.mjs：用完但沒有重置時間，只印提醒不印時間', async () => {
  const r = await sendWith({ state: 'exhausted', window: null, resets_at: null, read_at: null })
  assert.equal(r.lines[1], '提醒：這封信已寄出，但對方額度可能不夠、已經停止回應。')
})

test('#5390 雲端範本 send.mjs：正常、過期、不明、沒有這個欄位都只印一行', async () => {
  for (const q of [{ state: 'ok' }, { state: 'stale' }, { state: 'unknown' }, undefined]) {
    const r = await sendWith(q)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.lines.length, 1, JSON.stringify(q))
  }
})
