import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { cleanEnv, install, pollSource, repoDir, sleep, tmp } from './_helpers.mjs'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, PID, get, phone, skip, world } from '../../../supabase/test/_retry_world.mjs'

const NAMES = ['小雲', '小風']
closeAtEnd()
let w, server, asked = [], turn = Promise.resolve()
const dirs = []

before(async () => {
  if (skip) return
  w = await world()
  keepUntilEnd(w.db)
  await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
  server = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const raw = Buffer.concat(parts).toString('utf8'), url = new URL(req.url, 'http://x')
    if (url.searchParams.get('action') === 'partner_status') asked.push(JSON.parse(raw))
    const reply = turn.then(() => w.handle(new Request('http://relay.test/relay' + url.search, { method: req.method, headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body: req.method === 'POST' ? raw : undefined })))
    turn = reply.catch(() => {})
    const r = await reply.catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }))
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'text/plain', connection: 'close' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
})
after(() => { server?.closeAllConnections(); server?.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

function box(names) {
  const d = tmp()
  dirs.push(d)
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
  const env = now => cleanEnv({ ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_KEY: 'key-cloud', ASN_RELAY_ID: CLD, ASN_NODE_ID: CLD, ASN_CLOUD_HOME: d, ASN_STATE_DIR: d, ASN_CLOUD_NAMES: now, ASN_AGENT_NAME: NAMES[0], ASN_CLOUD_ENGINE: 'claude', PYTHONIOENCODING: 'utf-8' })
  const run = (cmd, args, now = names) => new Promise(done => {
    const c = spawn(cmd, args, { env: env(now), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    c.stdout.on('data', x => (said += x)); c.stderr.on('data', x => (said += x))
    c.on('close', status => done({ status, said }))
  })
  return {
    d, status: (args, now) => run(process.execPath, [path.join(d, 'status.mjs'), ...args], now),
    poll: args => run('python3', [path.join(d, 'poll.py'), ...args]),
    muse: args => run('python3', [path.join(repoDir, 'plugins/muse/asn.py'), ...args]),
    ids: () => JSON.parse(fs.readFileSync(path.join(d, 'partner.json'), 'utf8')),
    async recvOnce(now = names) {
      const log = path.join(d, 'recv.log'), ready = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('partner ids ready').length : 1), was = ready()
      const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: env(now), windowsHide: true, stdio: 'ignore' })
      for (let i = 0; i < 200 && ready() === was; i++) await sleep(50)
      c.kill()
      await new Promise(r => (c.exitCode !== null || c.signalCode ? r() : c.on('close', r)))
      assert.ok(ready() > was, fs.readFileSync(log, 'utf8'))
    },
  }
}
const seen = async () => Object.fromEntries((await w.ok('list', get(phone))).members.find(m => m.id === CLD).agents.map(a => [a.name, a.status_text ?? null]))

test('雲端夥伴回報自己在做什麼：名單看得到，住兩位時各改各的，清得掉', { skip }, async () => {
  const b = box(NAMES.join(','))
  const early = await b.status(['還沒登記'])
  assert.deepEqual([early.status, /還沒有夥伴編號.*partner ids ready/.test(early.said)], [2, true], early.said)
  await b.recvOnce()
  const r = await b.status(['  在審網頁版\n登入的修改 '])
  assert.deepEqual([r.status, r.said.trim()], [0, 'status updated'])
  assert.equal((await b.status(['在寫說明文件', '--as', '小風'])).status, 0)
  assert.deepEqual(await seen(), { 小雲: '在審網頁版 登入的修改', 小風: '在寫說明文件' })
  const gone = await b.status(['--clear'])
  assert.deepEqual([gone.status, gone.said.trim()], [0, 'status cleared'])
  assert.deepEqual(await seen(), { 小雲: null, 小風: '在寫說明文件' })
  const poll = box(NAMES[0])
  fs.writeFileSync(path.join(poll.d, 'partner.json'), JSON.stringify({ node: CLD, name: NAMES[0], engine: 'claude', partner_id: Object.values(b.ids().ids)[0] }))
  assert.equal((await poll.poll(['status', '輪詢版也能回報'])).status, 0)
  assert.equal((await seen()).小雲, '輪詢版也能回報')
  assert.equal((await poll.poll(['status', '--clear'])).status, 0)
  assert.equal((await seen()).小雲, null)
  assert.equal((await b.muse(['partner_status', '--partner-id', Object.values(b.ids().ids)[0], '--text', 'Muse 也能回報'])).status, 0)
  assert.equal((await seen()).小雲, 'Muse 也能回報')
  const changed = await b.status(['名單改了還沒重啟', '--as', '小風'], '小風,小雲')
  assert.deepEqual([changed.status, /還沒有夥伴編號/.test(changed.said)], [2, true], '不拿錯位的編號，免得改到另一位')
  await b.recvOnce('小雲→小雨,小風')
  assert.equal((await b.status(['改名後還是同一位', '--as', '小雨'], '小雲→小雨,小風')).status, 0)
  assert.equal((await b.status(['箭頭拿掉也認得', '--as', '小雨'], '小雨,小風')).status, 0)
  assert.equal((await w.db.query(`select status_text from relay.partners where partner_id = $1`, [Object.values(b.ids().ids)[0]])).rows[0].status_text, '箭頭拿掉也認得')
})

test('別人的夥伴改不到；後台說不行，指令要說沒有更新、結束碼不是 0', { skip }, async () => {
  const b = box(NAMES[0])
  fs.writeFileSync(path.join(b.d, 'partner.json'), JSON.stringify({ node: CLD, name: NAMES[0], engine: 'claude', partner_id: PID }))
  for (const r of [await b.status(['冒充']), await b.poll(['status', '冒充']), await b.muse(['partner_status', '--partner-id', PID, '--text', '冒充'])]) {
    assert.notEqual(r.status, 0)
    assert.match(r.said, /狀態沒有更新|not_found/)
  }
  assert.equal((await w.db.query(`select status_text from relay.partners where partner_id = $1`, [PID])).rows[0].status_text, null)
})

test('太長、沒寫、多寫、不是自己的名字、有像金鑰的字：本機就擋下，不送出去', { skip }, async () => {
  const b = box(NAMES[0]), id = `p_${'c'.repeat(20)}`
  fs.writeFileSync(path.join(b.d, 'partner.json'), JSON.stringify({ node: CLD, name: NAMES[0], engine: 'claude', partner_id: id }))
  asked = []
  const secrets = ['token: abc', '登入用 https://me:pw@x.tw', `新的 ${'sk'}-abcdefghijklmnop`, 'Bearer abcdef', '"api_key" = 1']
  const bad = [['字'.repeat(61), /61 字，超過 60 字/], ...secrets.map(s => [s, /像金鑰或密碼/])]
  for (const [text, why] of bad) {
    for (const r of [await b.status([text]), await b.poll(['status', text]), await b.muse(['partner_status', '--partner-id', id, '--text', text])]) {
      assert.notEqual(r.status, 0, text)
      assert.match(r.said, why, text)
    }
  }
  for (const args of [[], [' '], ['兩', '句'], ['--clear', '一句'], ['--what']]) {
    assert.equal((await b.status(args)).status, 1, args.join())
    assert.equal((await b.poll(['status', ...args])).status, 1, args.join())
  }
  const other = await b.status(['嗨', '--as', '小明'])
  assert.deepEqual([other.status, /不在自己的名字清單上/.test(other.said)], [1, true])
  assert.deepEqual(asked, [])
  assert.equal((await b.status(['字'.repeat(60)])).status, 4)
  assert.equal(asked.length, 1)
})
