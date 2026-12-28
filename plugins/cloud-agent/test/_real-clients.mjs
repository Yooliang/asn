import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { CLD, phone, post } from '../../../supabase/test/_retry_world.mjs'
import { sourceText } from '../build.mjs'
import { cleanEnv, install, pollSource, repoDir, runNode, runPython } from './_helpers.mjs'

const KEY = 'key-cloud'
export const NAME = '小雲', MUSE = path.join(repoDir, 'plugins/muse')

export async function serve(w, reword = text => text) {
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
    res.end(reword(await r.text()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  return { asked, url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close() } }
}

export function clientOf(name, env, d) {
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

export async function joinCloud(w) {
  await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
  await w.ok('roster', post({ as: KEY }, { agents: [{ name: NAME, status: 'idle', engine: 'claude' }], platform: 'linux' }))
  const claim = await w.ok('partner_claim', post({ as: KEY }, { claim_key: 'a'.repeat(32), engine: 'claude' }))
  await w.ok('partner_sync', post({ as: KEY }, { windows: [{ name: NAME, partner_id: claim.partner_id, engine: 'claude' }] }))
  await w.ok('group_ai_add', post(phone, { room: w.room, keys: [[CLD, NAME].join('~')] }))
  return claim
}

export function setUp(d, url, claim) {
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
  for (const f of ['ledger_rules.py', 'ledger_files.py', 'ledger_mail.py']) fs.writeFileSync(path.join(d, f), sourceText(`muse/${f}`))
  fs.writeFileSync(path.join(d, 'partner.json'), JSON.stringify({ node: CLD, name: NAME, engine: 'claude', partner_id: claim.partner_id }))
  return cleanEnv({ ASN_RELAY_URL: url, ASN_RELAY_KEY: KEY, ASN_RELAY_ID: CLD, ASN_NODE_ID: CLD, ASN_CLOUD_HOME: d, ASN_STATE_DIR: d, ASN_CLOUD_NAMES: NAME, ASN_AGENT_NAME: NAME, ASN_CLOUD_ENGINE: 'claude', ASN_RECV_POLL_MS: '400', PYTHONIOENCODING: 'utf-8' })
}
