import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { cleanEnv, install, pollSource, runNode, runPython, sleep, tmp } from './_helpers.mjs'
import { linesOf } from './_ledger-world.mjs'
import { realBackend } from './_real_backend.mjs'
import { closeAtEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, U2, get, phone, post, skip } from '../../../supabase/test/_retry_world.mjs'

const NAME = '小雲'
closeAtEnd()
let d, w, url, stop, door, reached, down = '', reply = null
before(async () => {
  if (skip) return
  ({ w, url, stop } = await realBackend(action => action === down))
  door = http.createServer(async (req, res) => {
    const parts = []
    for await (const p of req) parts.push(p)
    const body = Buffer.concat(parts).toString()
    const step = reply && req.url.includes('partner_sync') && JSON.stringify(JSON.parse(body).windows).includes('小霧') ? reply : null
    if (step?.status) return res.writeHead(step.status, { connection: 'close' }).end('{}')
    http.request(url + '/' + req.url.slice(req.url.indexOf('?')), { method: req.method, headers: req.headers }, got => {
      const back = []
      got.on('data', x => back.push(x)).on('end', () => {
        if (step?.lost) { reached?.(); return step.lost === 'hang' ? undefined : res.destroy() }
        res.writeHead(got.statusCode, { 'content-type': 'application/json', connection: 'close' }).end(Buffer.concat(back))
      })
    }).end(body)
  })
  await new Promise(ok => door.listen(0, '127.0.0.1', ok))
})
after(() => { stop?.(); door?.closeAllConnections(); door?.close() })
beforeEach(async t => {
  d = tmp()
  install(d)
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, "return os.environ['ASN_RELAY_KEY']") + '\n')
  t.after(() => fs.rmSync(d, { recursive: true, force: true }))
  if (skip) return
  down = ''
  reply = null
  await w.db.exec(`delete from relay.partner_ops where node = '${CLD}'; delete from relay.partners where node = '${CLD}'; delete from relay.roster where node = '${CLD}'; delete from relay.asn_presence where node = '${CLD}'; update relay.nodes set caps = null, caps_at = null where id = '${CLD}'`)
})

const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: NAME, ASN_CLOUD_ENGINE: 'claude', ASN_RELAY_ID: CLD, ASN_RELAY_KEY: 'key-cloud', ASN_RECV_POLL_MS: '200', PYTHONIOENCODING: 'utf-8', ASN_RELAY_URL: door ? `http://127.0.0.1:${door.address().port}` : url, ...extra })
const until = async (what, check) => { for (let i = 0; i < 150; i++) { const got = await check(); if (got) return got; await sleep(100) } assert.fail(`等不到：${what}`) }
const RUNNERS = {
  'recv.mjs': async (work, extra) => {
    const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: envOf({ ASN_RELAY_ANON_KEY: 'fake-anon', ...extra }), stdio: 'ignore', windowsHide: true })
    try { return await work(async () => {}) } finally { c.kill(); await new Promise(r => c.on('close', r)) }
  },
  'poll.py': (work, extra) => work(async () => { const r = await runPython([path.join(d, 'poll.py')], envOf(extra)); assert.equal(r.status, 0, r.stdout + r.stderr) }),
}
const agents = async () => (await w.ok('list', get(phone))).members.find(m => m.id === CLD)?.agents ?? []
const takes = async () => (await w.ok('launchers', get(phone))).machines.find(m => m.node === CLD)?.caps?.partner_ops === 1
const ask = (op, partner_id, more = {}) => w.call('partner_op', post(phone, { node: CLD, partner_id, op, ...more }))
const rowOf = async id => (await w.ok('partner_ops', get(phone, { ids: id }))).ops[0]
async function answered(round, op, partner_id, more) {
  const { status, body } = await ask(op, partner_id, more)
  assert.equal(status, 200, JSON.stringify(body))
  await round()
  return await until(`${op} 有結果`, async () => { const row = await rowOf(body.id); return !['pending', 'taken'].includes(row.status) && row })
}
async function online(round) {
  await round(); await round()
  return await until('上線、登記好、說自己會收指令', async () => { const ids = (await agents()).flatMap(a => a.partner_id ?? []); return (await takes()) && ids.length && ids })
}
const report = (...args) => runNode([path.join(d, 'report.mjs'), ...args], envOf())

for (const [file, start] of Object.entries(RUNNERS)) {
  test(`${file} 對真後台：詳情答得出忙不忙、額度用完沒；做不到的馬上說不行`, { skip }, async () => {
    await start(async round => {
      const [partner] = await online(round)
      assert.deepEqual((await answered(round, 'info', partner)).result, { kind: 'cloud', engine: 'claude', status: 'idle' })
      await report('limit')
      assert.equal((await answered(round, 'info', partner)).result.status, 'quota')
      assert.equal((await ask('close', partner)).body.error, 'no_launcher', '改名以外的照舊擋')
    })
  })

  test(`${file} 對真後台：改名還是同一位，群組跟著改、舊的點名不重來、重開後與用舊名字叫都對`, { skip }, async () => {
    const inbox = () => linesOf(path.join(d, 'inbox.jsonl')).filter(m => m.room === room)
    let partner, room
    await start(async round => {
      [partner] = await online(round)
      room = (await w.ok('group_create', post(phone, { name: '改名', ai: [`${CLD}~小雲`] }))).id
      fs.appendFileSync(path.join(d, 'inbox.jsonl'), '')
      assert.deepEqual(inbox(), [], '信箱檔剛建好、還沒寫進信，也讀得了')
      await w.ok('room_post', post(phone, { room, body: `@${NAME} 舊的事` }))
      await round()
      await until('收到舊的點名', () => inbox().length === 1)
      await report('limit', '--login')
      const row = await answered(round, 'rename', partner, { new_name: '小雨' })
      assert.deepEqual([row.status, row.result], ['ok', { new_name: '小雨' }])
      assert.deepEqual((await agents()).map(a => [a.name, a.partner_id, a.status]), [['小雨', partner, 'login-required']])
    })
    await start(async round => {
      await round(); await round()
      await w.ok('room_post', post(phone, { room, body: '@小雨 新的事' }))
      await round()
      await until('收到新的點名', () => inbox().length === 2)
      await sleep(500)
      assert.deepEqual(inbox().map(m => [m.to_agent, m.body]), [[NAME, `@${NAME} 舊的事`], ['小雨', '@小雨 新的事']])
      assert.equal((await report('ok', '--as', NAME)).status, 0, '掛勾還寫著舊名字也認得')
      await round()
      assert.equal((await answered(round, 'info', partner)).result.status, 'idle')
      const again = await answered(round, 'rename', partner, { new_name: '小雪' })
      assert.equal(again.status, 'ok')
      assert.deepEqual((await agents()).map(a => [a.name, a.partner_id]), [['小雪', partner]])
    })
  })

  test(`${file} 對真後台：改名時 ASN 出錯就說還不確定，之後名單回到原本的名字`, { skip }, async () => {
    await start(async round => {
      const [partner] = await online(round)
      down = 'partner_sync'
      assert.equal((await answered(round, 'rename', partner, { new_name: '小霧' })).status, 'unconfirmed')
      down = ''
      await round()
      assert.deepEqual((await agents()).map(a => [a.name, a.partner_id]), [[NAME, partner]])
      assert.equal(fs.existsSync(path.join(d, 'renamed.json')), false)
    })
  })
}

const listed = async () => (await agents()).map(a => [a.name, a.partner_id])
const backTo = (round, partner) => until('名單回到原本的名字，還是同一位', async () => { await round(); return JSON.stringify((await listed())[0]) === JSON.stringify([NAME, partner]) })

for (const [file, start] of Object.entries(RUNNERS)) {
  test(`${file} 對真後台：ASN 收下了但回應斷在半路，馬上回到原本的名字、還是同一位`, { skip }, async () => {
    await start(async round => {
      const [partner] = await online(round)
      reply = { lost: 'cut' }
      assert.equal((await answered(round, 'rename', partner, { new_name: '小霧' })).status, 'unconfirmed')
      reply = null
      await backTo(round, partner)
    })
  })

  test(`${file} 對真後台：ASN 收下了、自己還沒記好就被關掉，重開後還是同一位`, { skip }, async () => {
    let partner
    reply = null
    const cut = new Promise(ok => (reached = ok))
    await start(async round => {
      [partner] = await online(round)
      reply = { lost: 'hang' }
      assert.equal((await ask('rename', partner, { new_name: '小霧' })).status, 200)
      if (file === 'recv.mjs') return await cut
      const c = spawn('python3', [path.join(d, 'poll.py')], { env: envOf(), stdio: 'ignore', windowsHide: true })
      await cut
      c.kill('SIGKILL')
      await new Promise(r => c.on('close', r))
    })
    reply = null
    await start(round => backTo(round, partner))
  })

  test(`${file} 對真後台：ASN 收下了、自己存不了新名字，說沒做成，名單回到原本的名字`, { skip }, async () => {
    await start(async round => {
      const [partner] = await online(round)
      fs.mkdirSync(path.join(d, 'renamed.json'))
      assert.equal((await answered(round, 'rename', partner, { new_name: '小霧' })).status, 'failed')
      await backTo(round, partner)
    })
  })

  test(`${file} 對真後台：ASN 說太快了，請人稍後再試，不叫人換名字`, { skip }, async () => {
    await start(async round => {
      const [partner] = await online(round)
      reply = { status: 429 }
      assert.match((await answered(round, 'rename', partner, { new_name: '小霧' })).detail, /稍後再試/)
      await backTo(round, partner)
    })
  })
}

test('recv.mjs 住兩位：只改被點到的那一位，撞名就說換一個，另一位的信不會算錯人', { skip }, async () => {
  const two = { ASN_CLOUD_NAMES: `${NAME},小風` }
  await RUNNERS['recv.mjs'](async round => {
    await until('兩位都上線', async () => (await takes()) && (await agents()).filter(a => a.partner_id).length === 2)
    const byName = Object.fromEntries((await agents()).map(a => [a.name, a.partner_id]))
    assert.equal((await answered(round, 'rename', byName['小風'], { new_name: '小雨' })).status, 'ok')
    assert.deepEqual(Object.fromEntries((await agents()).map(a => [a.name, a.partner_id])), { [NAME]: byName[NAME], 小雨: byName['小風'] })
    assert.equal((await ask('rename', byName[NAME], { new_name: '小雨' })).body.error, 'name_taken')
  }, two)
  fs.appendFileSync(path.join(d, 'inbox.jsonl'), JSON.stringify({ id: 'x1', from_node: 'w', to_agent: '小風', body: '改名前寄的' }) + '\n')
  const seen = await runNode([path.join(d, 'inbox.mjs'), '--json', '--agent', '小雨'], envOf(two))
  assert.deepEqual(seen.stdout.trim().split('\n').map(x => JSON.parse(x).id), ['x1'])
})

test('權限照舊：不是主人、別人的帳號、不會收指令的舊版雲端夥伴，都不能改名', { skip }, async () => {
  await RUNNERS['recv.mjs'](async round => {
    const [partner] = await online(round)
    const rename = { node: CLD, partner_id: partner, op: 'rename', new_name: '小雨' }
    assert.equal((await w.call('partner_op', post({ as: 'key-guest', user: U2 }, rename))).body.error, 'not_found')
    assert.equal((await w.call('partner_op', post({ as: 'key-phone' }, rename))).status, 401)
    assert.equal((await w.call('partner_op', post({ as: 'key-phone', user: U2 }, rename))).body.error, 'forbidden')
    await w.db.exec(`update relay.nodes set caps = '{"cloud_presence":1}' where id = '${CLD}'`)
    assert.equal((await w.call('partner_op', post(phone, rename))).body.error, 'no_launcher')
    await w.db.exec(`update relay.nodes set caps = '{"partner_ops":1}', kind = 'claude' where id = '${CLD}'`)
    assert.equal((await w.call('partner_op', post(phone, rename))).body.error, 'no_launcher', '一般電腦要主人打開遠端管理')
    await w.db.exec(`update relay.nodes set kind = 'cloud' where id = '${CLD}'`)
  })
})

test('收信要等很久才輪到一次、又沒有門鈴：不說自己會收指令，免得按了逾時', { skip }, async () => {
  await RUNNERS['recv.mjs'](async () => {
    await until('報到了', async () => (await w.db.query('select caps from relay.nodes where id = $1', [CLD])).rows[0].caps)
    assert.equal(await takes(), false)
  }, { ASN_RECV_POLL_MS: '120000' })
  await w.db.exec(`update relay.nodes set caps = null, caps_at = null where id = '${CLD}'`)
  fs.writeFileSync(path.join(d, 'last-poll.json'), String(Date.now() / 1000 - 300))
  await RUNNERS['poll.py'](round => round())
  assert.equal(await takes(), false)
})
