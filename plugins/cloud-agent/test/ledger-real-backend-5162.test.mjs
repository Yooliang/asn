import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, phone, post, skip, U1, world } from '../../../supabase/test/_retry_world.mjs'
import { sourceText } from '../build.mjs'
import { cleanEnv, install, pollSource, repoDir, runNode, runPython, tmp } from './_helpers.mjs'
import { linesOf, stateOf, until } from './_ledger-world.mjs'

const NAME = '小雲', KEY = 'key-cloud', MUSE = path.join(repoDir, 'plugins/muse')
closeAtEnd()

async function serve(w) {
  let turn = Promise.resolve()
  const asked = []
  const server = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const url = new URL(req.url, 'http://x'), raw = Buffer.concat(parts).toString('utf8')
    asked.push({ action: url.searchParams.get('action'), brief: url.searchParams.get('brief'), ...(raw ? JSON.parse(raw) : {}) })
    const reply = turn.then(() => w.handle(new Request('http://relay.test/relay' + url.search, {
      method: req.method, headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body: req.method === 'POST' ? raw : undefined })))
    turn = reply.catch(() => {})
    const r = await reply.catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }))
    res.writeHead(r.status, { 'content-type': 'application/json', connection: 'close' })
    res.end(await r.text())
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  return { asked, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close() } }
}

function clientOf(name, env, d) {
  const inbox = (...args) => runNode([path.join(d, 'inbox.mjs'), ...args], env)
  const cloud = {
    list: async () => (await inbox('--json')).stdout.split('\n').filter(Boolean).map(l => JSON.parse(l)),
    claim: async id => assert.equal((await inbox('--claim', id)).status, 0),
    done: async id => assert.equal((await inbox('--done', id)).status, 0),
  }
  if (name === 'recv.mjs') {
    const kid = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env, stdio: 'ignore' })
    return { ...cloud, round: async () => {}, stop: () => new Promise(r => { kid.on('exit', r); kid.kill('SIGKILL') }) }
  }
  const run = async args => { const r = await runPython(args, env); assert.equal(r.status, 0, r.stderr + r.stdout); return JSON.parse(r.stdout.trim().split('\n').at(-1)) }
  if (name === 'poll.py') return { ...cloud, round: () => run([path.join(d, 'poll.py')]), stop: async () => {} }
  const tokens = new Map()
  return {
    list: async () => (await run([path.join(MUSE, 'inbox.py'), 'list', '--body', '--limit', '50'])).result.messages,
    claim: async id => tokens.set(id, (await run([path.join(MUSE, 'inbox.py'), 'claim', id])).result.token),
    done: async id => { await run([path.join(MUSE, 'inbox.py'), 'done', id, '--token', tokens.get(id)]) },
    round: () => run([path.join(MUSE, 'poll.py'), '--fast']), stop: async () => {},
  }
}

test('自動檢查那一步裝了 pglite，下面幾支沒有被略過', { skip: process.env.CI ? false : '只在自動檢查時看' }, () => assert.equal(skip, false))

for (const name of ['recv.mjs', 'poll.py', 'Muse']) {
  test(`#5162 ${name} 對真的後台：開關打開後，一對一與群組點名都從帳本收，認領、做完後台看得到；關回去照舊收`, { skip }, async () => {
    const w = await world(), d = tmp(), relay = await serve(w)
    keepUntilEnd(w.db)
    let client
    try {
      await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
      await w.ok('roster', post({ as: KEY }, { agents: [{ name: NAME, status: 'idle', engine: 'claude' }], platform: 'linux' }))
      const claim = await w.ok('partner_claim', post({ as: KEY }, { claim_key: 'a'.repeat(32), engine: 'claude' }))
      await w.ok('partner_sync', post({ as: KEY }, { windows: [{ name: NAME, partner_id: claim.partner_id, engine: 'claude' }] }))
      await w.ok('group_ai_add', post(phone, { room: w.room, keys: [[CLD, NAME].join('~')] }))
      const { error } = await w.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: true })
      assert.equal(error ?? null, null)
      install(d)
      fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
      for (const f of ['ledger_rules.py', 'ledger_files.py', 'ledger_mail.py']) fs.writeFileSync(path.join(d, f), sourceText(`muse/${f}`))
      fs.writeFileSync(path.join(d, 'partner.json'), JSON.stringify({ node: CLD, name: NAME, engine: 'claude', partner_id: claim.partner_id }))
      const env = cleanEnv({ ASN_RELAY_URL: relay.url, ASN_RELAY_KEY: KEY, ASN_RELAY_ID: CLD, ASN_NODE_ID: CLD, ASN_CLOUD_HOME: d, ASN_STATE_DIR: d, ASN_CLOUD_NAMES: NAME, ASN_AGENT_NAME: NAME, ASN_CLOUD_ENGINE: 'claude', ASN_RECV_POLL_MS: '400', PYTHONIOENCODING: 'utf-8' })
      const mail = body => w.ok('send', post(phone, { to_node: CLD, to_agent: NAME, body, expects_reply: true, as_person: true }))
      client = clientOf(name, env, d)
      await until(async () => { await client.round(); return stateOf(d, w.room) }, '帳本打開', 20_000)
      await mail('一對一')
      await w.ok('room_post', post(phone, { room: w.room, body: `@${NAME} 群組點名` }))
      const got = await until(async () => { await client.round(); const l = await client.list(); return l.length >= 2 && l }, '兩封都到', 20_000)
      assert.deepEqual(got.map(m => m.body).sort(), [`@${NAME} 群組點名`, '一對一'].sort())
      assert.deepEqual(linesOf(path.join(d, 'inbox.jsonl')), [], '沒有另存一份舊信箱')
      const seats = Object.keys(stateOf(d, w.room).seats)
      assert.deepEqual(seats, [`p:${claim.partner_id}`], '群組成員用後台給的身分入座')
      const one = got.find(m => m.body === '一對一')
      await client.claim(one.id)
      await client.done(one.id)
      const acked = async () => (await w.db.query(`select c.acked_seq::int n from relay.room_cursors c where c.node = $1 and c.identity = $2`, [CLD, `p:${claim.partner_id}`])).rows[0]?.n
      await until(async () => { await client.round(); return (await acked()) === 1 }, '後台知道做完了', 20_000)
      assert.deepEqual((await client.list()).map(m => m.body), [`@${NAME} 群組點名`])
      await w.rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: false })
      await mail('關回去')
      await until(async () => { await client.round(); return (await client.list()).some(m => m.body === '關回去') }, '照舊收', 20_000)
      assert.equal(relay.asked.filter(q => q.action === 'room_list' && q.brief !== '1').length > 0, name !== 'recv.mjs', '收信常駐那支只問精簡版')
    } finally { await client?.stop(); relay.close(); fs.rmSync(d, { recursive: true, force: true }) }
  })
}
