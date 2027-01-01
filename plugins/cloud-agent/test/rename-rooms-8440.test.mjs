import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cleanEnv, install, pollSource, repoDir, sleep, tmp } from './_helpers.mjs'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, phone, post, skip, world } from '../../../supabase/test/_retry_world.mjs'

closeAtEnd()
let w, server, turn = Promise.resolve()
const dirs = []

before(async () => {
  if (skip) return
  w = await world()
  keepUntilEnd(w.db)
  await w.db.exec('update relay.roster_bell_conf set gap_seconds = 0')
  server = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const search = new URL(req.url, 'http://x').search
    const reply = turn.then(() => w.handle(new Request('http://relay.test/relay' + search, { method: req.method, headers: { 'x-relay-key': req.headers['x-relay-key'], 'content-type': 'application/json' }, body: req.method === 'POST' ? Buffer.concat(parts).toString('utf8') : undefined })))
    turn = reply.catch(() => {})
    const r = await reply.catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }))
    res.writeHead(r.status, { 'content-type': 'application/json', connection: 'close' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
})
after(() => { server?.closeAllConnections(); server?.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

function agent() {
  const d = tmp()
  dirs.push(d)
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
  fs.writeFileSync(path.join(d, 'pre.mjs'), `const real = fetch\nglobalThis.fetch = (u, o) => (String(u).startsWith('http://127.') ? real(u, o) : Promise.reject(new Error('只連本機')))`)
  const env = names => cleanEnv({ ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_KEY: 'key-cloud', ASN_RELAY_ID: CLD, ASN_NODE_ID: CLD, ASN_CLOUD_HOME: d, ASN_STATE_DIR: d, ASN_CLOUD_NAMES: names, ASN_AGENT_NAME: names.split('→').at(-1), ASN_CLOUD_ENGINE: 'claude', ASN_RECV_POLL_MS: '300', PYTHONIOENCODING: 'utf-8' })
  const run = (cmd, args, names) => new Promise(done => {
    const c = spawn(cmd, args, { env: env(names), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    c.stdout.on('data', x => (out += x)); c.stderr.on('data', x => (err += x))
    c.on('close', status => done({ status, out, err }))
  })
  const log = () => { try { return fs.readFileSync(path.join(d, 'recv.log'), 'utf8') } catch { return '' } }
  const mails = () => { try { return fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) } catch { return [] } }
  return {
    d, mails, run,
    left: async names => (await run(process.execPath, [path.join(d, 'inbox.mjs'), '--json'], names)).out.trim().split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l)),
    done: (names, id) => run(process.execPath, [path.join(d, 'inbox.mjs'), '--done', id], names),
    async recv(names) {
      const was = log().split('partner ids ready').length
      const c = spawn(process.execPath, ['--import', pathToFileURL(path.join(d, 'pre.mjs')).href, path.join(d, 'recv.mjs')], { env: env(names), windowsHide: true, stdio: 'ignore' })
      for (let i = 0; i < 160 && log().split('partner ids ready').length === was; i++) await sleep(50)
      await sleep(1500)
      c.kill()
      if (c.exitCode === null && !c.signalCode) await new Promise(r => c.on('close', r))
    },
  }
}

const bodiesIn = (room, rows) => rows.filter(m => m.room === room).map(m => m.body)
const say = (room, body) => w.ok('room_post', post(phone, { room, body }))
const BEFORE = { 'recv.mjs': `${CLD}~甲r`, 'poll.py': `${CLD}~甲p`, 'Muse poll.py': `${CLD}~甲m` }
const RECEIVERS = {
  'recv.mjs': a => names => a.recv(names),
  'poll.py': a => async names => { for (let i = 0; i < 2; i++) assert.equal((await a.run('python3', [path.join(a.d, 'poll.py')], names)).status, 0) },
  'Muse poll.py': a => {
    let id = ''
    const muse = (file, ...args) => names => a.run('python3', [path.join(repoDir, 'plugins/muse', file), ...args], names)
    return async names => {
      await muse('asn.py', 'roster')(names)
      id ||= JSON.parse((await muse('asn.py', 'partner_claim')(names)).out).result.partner_id
      await muse('asn.py', 'partner_sync', '--partner-id', id)(names)
      const r = await muse('poll.py')(names)
      assert.equal(r.status, 0, r.out + r.err)
    }
  },
}

for (const [label, start] of Object.entries(RECEIVERS)) {
  test(`#8440 ${label}：改名後，處理過的群組點名不再出現；沒處理的還在、標得掉；新的照收`, { skip }, async () => {
    const a = agent(), go = start(a), A = BEFORE[label].split('~')[1], B = A.replace('甲', '乙')
    const { id: room } = await w.ok('group_create', post(phone, { name: label, ai: [] }))
    await go(A)
    await w.ok('group_ai_add', post(phone, { room, keys: [BEFORE[label]] }))
    await go(A)
    await say(room, `@${A} 做過的`)
    await say(room, `@${A} 還沒做的`)
    await go(A)
    assert.deepEqual(bodiesIn(room, a.mails()), [`@${A} 做過的`, `@${A} 還沒做的`])
    await a.done(A, (await a.left(A)).find(m => m.room === room).id)
    const names = label === 'Muse poll.py' ? B : `${A}→${B}`
    await go(names)
    await go(names)
    assert.deepEqual(bodiesIn(room, a.mails()), [`@${A} 做過的`, `@${A} 還沒做的`], '改名後沒有多出來')
    const [kept, ...more] = (await a.left(names)).filter(m => m.room === room)
    assert.deepEqual([kept.body, more.length], [`@${A} 還沒做的`, 0])
    assert.equal((await a.done(names, kept.id)).status, 0)
    await say(room, `@${B} 改名後的`)
    await go(names)
    assert.deepEqual(bodiesIn(room, await a.left(names)), [`@${B} 改名後的`])
  })
}

test('#8440 住兩位時只接自己改名前的位置：另一位、離開的人的位置不拿；群組裡還列著的不動', async () => {
  const d = tmp()
  dirs.push(d)
  install(d)
  fs.writeFileSync(path.join(d, 'partner.json'), JSON.stringify({ node: CLD, former: { 更早的名字: '小華' } }))
  fs.writeFileSync(path.join(d, 't.mjs'), `import { takeOldCursor } from './lib.mjs'
const cur = { 'g|${CLD}~小明': 7, 'g|${CLD}~更早的名字': 9, 'g|${CLD}~小真': 3, 'g|${CLD}~離開的人': 50, 'h|${CLD}~小明': 99, 'g|${CLD}': 1 }
const room = { id: 'g', mine: [{ member: '${CLD}~小華' }, { member: '${CLD}~小真' }] }
console.log(JSON.stringify([takeOldCursor(cur, room, '${CLD}~小華'), takeOldCursor(cur, room, '${CLD}~新來的'), cur]))`)
  const out = await new Promise(done => {
    const c = spawn(process.execPath, [path.join(d, 't.mjs')], { env: cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_ID: CLD, ASN_CLOUD_NAMES: '小真,小明→小華,新來的' }), windowsHide: true })
    let s = ''
    c.stdout.on('data', x => (s += x))
    c.on('close', () => done(JSON.parse(s)))
  })
  assert.deepEqual(out, [true, false, { [`g|${CLD}~小真`]: 3, [`g|${CLD}~離開的人`]: 50, [`h|${CLD}~小明`]: 99, [`g|${CLD}`]: 1, [`g|${CLD}~小華`]: 9 }])
})
