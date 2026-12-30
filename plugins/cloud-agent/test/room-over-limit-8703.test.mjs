import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, phone, post, skip, world } from '../../../supabase/test/_retry_world.mjs'
import { cleanEnv, doc, install, pollSource, repoDir, tmp } from './_helpers.mjs'

closeAtEnd()

const UUID = '11111111-1111-4111-8111-111111111111'
const OVER = '提醒：一則最多點名 8 位，小寶（家用機）、小美（筆電） 沒有點到。請再傳一則點他們。'
const MISSED = '提醒：這則已貼出，但沒有點到 @阿華，群組裡沒有這個名字。'

const run = (cmd, args, env, input) => new Promise(done => {
  const c = spawn(cmd, args, { env, windowsHide: true })
  let out = '', err = ''
  c.stdout.on('data', x => (out += x)); c.stderr.on('data', x => (err += x))
  c.on('close', status => done({ status, said: out + err }))
  c.stdin.on('error', () => {})
  c.stdin.end(input)
})

async function said(answer, script, args, { id = 'cloudx', key = 'k-test', name = '小明', body = '嗨' } = {}) {
  const d = tmp()
  const server = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const r = await answer(req, Buffer.concat(parts).toString('utf8'))
    res.writeHead(200, { connection: 'close' })
    res.end(typeof r === 'string' ? r : JSON.stringify(r))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  try {
    install(d)
    fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_STATE_DIR: d, ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_ID: id, ASN_NODE_ID: id, ASN_RELAY_KEY: key,
      ASN_CLOUD_NAMES: name, ASN_AGENT_NAME: name, PYTHONIOENCODING: 'utf-8' })
    const file = script === 'asn.py' ? path.join(repoDir, 'plugins/muse/asn.py') : path.join(d, script)
    const r = await run(script.endsWith('.py') ? 'python3' : process.execPath, [file, ...args], env, body)
    assert.equal(r.status, 0, r.said)
    const [first, ...rest] = r.said.split('\n').filter(Boolean)
    assert.match(first, /seq|"id"|sent id/)
    return script === 'asn.py' ? [JSON.parse(first).result.note, ...rest].filter(Boolean) : rest
  } finally {
    server.closeAllConnections()
    server.close()
    fs.rmSync(d, { recursive: true, force: true })
  }
}
const fixed = body => req => (/action=room_list/.test(req.url) ? { rooms: [{ id: 'g1', mine: [{ member: 'cloudx~小明' }] }] } : body)

const POSTERS = { 'room.mjs': ['post', '--room', 'g1', '--body', '-'], 'poll.py': ['post', 'g1'] }

for (const [script, args] of Object.entries(POSTERS)) {
  test(`#8703 ${script} 發言：點名超過 8 位時說出誰沒點到，和電腦版同一句`, async () => {
    const over_limit = ['小寶（家用機）', ' 小美（筆電） ']
    assert.deepEqual(await said(fixed({ seq: 7, mentions: [], over_limit }), script, args), [OVER])
    assert.deepEqual(await said(fixed({ seq: 7, mentions: [], unmatched: ['阿華'], over_limit }), script, args), [MISSED, OVER])
  })

  test(`#8703 ${script} 發言：沒有超過、舊後台沒這一欄、欄位格式不對，都不多說也不當成沒貼出去`, async () => {
    for (const more of [{}, { over_limit: [], unmatched: [] }, { over_limit: 'x', unmatched: 'x' }, { over_limit: [null, ' ', 3], unmatched: [null] }]) {
      assert.deepEqual(await said(fixed({ seq: 7, mentions: [], ...more }), script, args), [], JSON.stringify(more))
    }
  })
}

test('#8703 poll.py 寄信：對方額度用完時的提醒和 send.mjs 同一句，其他狀態不說', async () => {
  const both = async recipient_quota => {
    const answer = fixed(recipient_quota === undefined ? { id: UUID } : { id: UUID, recipient_quota })
    const py = await said(answer, 'poll.py', ['send', 'W/阿華', '--no-reply'])
    assert.deepEqual(py, await said(answer, 'send.mjs', ['--to', 'W/阿華', '--body', '-', '--no-reply']), JSON.stringify(recipient_quota))
    return py
  }
  assert.deepEqual(await both({ state: 'exhausted', resets_at: '2026-12-19T16:05:09.12+00:00' }), ['提醒：這封信已寄出，但對方額度可能不夠、已經停止回應。預計台北時間 2026/12/20 00:05:09 重置。'])
  assert.deepEqual(await both({ state: 'exhausted', resets_at: null }), ['提醒：這封信已寄出，但對方額度可能不夠、已經停止回應。'])
  for (const q of [{ state: 'ok' }, { state: 'stale' }, { state: 'unknown' }, undefined]) assert.deepEqual(await both(q), [])
})

test('自動檢查那一步裝了 pglite，下面那支沒有被略過', { skip: process.env.CI ? false : '只在自動檢查時看' }, () => assert.equal(skip, false))

test('#8703 對真的後台一則點名 9 位：三份範本都說第 9 位沒點到，只點 8 位時不說', { skip }, async () => {
  const w = await world(), nine = Array.from({ length: 9 }, (_, i) => i + 1), names = nine.map(i => `夥伴${i}`)
  keepUntilEnd(w.db)
  await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
  await w.ok('roster', post({ as: 'key-pc' }, { agents: names.map(name => ({ name, status: 'idle', engine: 'claude' })), platform: 'windows' }))
  await w.ok('roster', post({ as: 'key-cloud' }, { agents: [{ name: '小雲', status: 'idle', engine: 'claude' }], platform: 'linux' }))
  await w.ok('group_ai_add', post(phone, { room: w.room, keys: ['cld5d6~小雲', ...nine.map(i => `wrk9b2~夥伴${i}`)] }))
  const real = async (req, raw) => (await w.handle(new Request('http://relay.test/relay' + new URL(req.url, 'http://x').search, {
    method: req.method, headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body: req.method === 'POST' ? raw : undefined }))).text()
  const posters = { 'room.mjs': ['post', '--room', w.room, '--body', '-'], 'poll.py': ['post', w.room], 'asn.py': ['room_post', '--room', w.room, '--body'] }
  for (const [script, args] of Object.entries(posters)) {
    const tell = who => {
      const body = `${who.map(n => `@${n}`).join(' ')} 請看`
      return said(real, script, script === 'asn.py' ? [...args, body] : args, { id: CLD, key: 'key-cloud', name: '小雲', body })
    }
    const over = await tell(names)
    assert.equal(over.length, 1, script)
    assert.match(over[0], /^提醒：一則最多點名 8 位，夥伴9[^、]* 沒有點到。請再傳一則點他們。$/, script)
    assert.deepEqual(await tell(names.slice(0, 8)), [], script)
  }
})

test('#8703 文件寫明 over_limit 是什麼、該怎麼做', () => {
  assert.match(doc, /"over_limit":\["第 9 位起的名字"\]/)
  assert.match(doc, /\*\*`over_limit` 是超過 8 位、沒點到的人\*\*/)
})
