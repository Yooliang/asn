import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { startFakeRelay, FAKE_KEY, ISSUED_KEY, JOIN_CODE } from '../../../supabase/test/_skill_fake_relay.mjs'
import { closeAtEnd, keepUntilEnd } from '../../../supabase/test/_pglite_close.mjs'
import { CLD, phone, post, skip, world } from '../../../supabase/test/_retry_world.mjs'
import { install, pluginDir, sleep, tmp } from './_helpers.mjs'

closeAtEnd()
const NO_PROC = process.platform === 'linux' ? false : 'start.sh 與「看是不是自己這個資料夾的程式」要在 Linux 上跑'
const LOCAL_ONLY = `const real = fetch\nglobalThis.fetch = (u, o) => (String(u).startsWith('http://127.') ? real(u, o) : Promise.reject(new Error('只連本機')))`
const DEAD_KEY = 'dead-key-for-test'
const read = f => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
const running = pid => { try { process.kill(pid, 0) } catch { return false } return read(`/proc/${pid}/cmdline`) !== '' }
const until = async (ok, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (ok()) return true; await sleep(50) } return false }

async function machine(work) {
  const st = await startFakeRelay({ node: 'cloudx' }), h = tmp(), mine = []
  st.approveAfter = 1
  const bin = path.join(h, 'bin'), pre = path.join(h, 'pre.mjs')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(pre, LOCAL_ONLY)
  const clean = { HOME: h, PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), NODE_OPTIONS: `--import ${pathToFileURL(pre).href}` }
  const node = (name, relayEnv = '') => {
    const d = path.join(h, name)
    fs.mkdirSync(d)
    install(d)
    fs.copyFileSync(path.join(pluginDir, 'bash/start.sh'), path.join(d, 'start.sh'))
    if (relayEnv) fs.writeFileSync(path.join(d, 'relay.env'), relayEnv)
    return d
  }
  const open = (cmd, args, env = {}, cwd = h) => {
    const c = spawn(cmd, args, { env: { ...clean, ...env }, cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    c.out = ''; c.err = ''
    c.stdout.on('data', x => (c.out += x)); c.stderr.on('data', x => (c.err += x))
    c.gone = new Promise(r => c.on('close', r))
    mine.push(c)
    return c
  }
  const run = async (...args) => { const c = open(...args), status = await c.gone; return { status, out: c.out.trim(), err: c.err.trim() } }
  const pidOf = (d, file = 'recv.pid') => Number(read(path.join(d, file)))
  const settings = (d, more = {}) => ({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: '小明', ASN_RECV_POLL_MS: '300', ...more })
  try { await work({ st, h, node, open, run, pidOf, settings }) }
  finally {
    for (const c of mine) if (c.exitCode === null && !c.signalCode) try { process.kill(-c.pid) } catch {}
    const left = () => (NO_PROC ? [] : fs.readdirSync('/proc').filter(pid => /^\d+$/.test(pid) && read(`/proc/${pid}/cmdline`).includes(h)))
    for (const pid of left()) try { process.kill(Number(pid)) } catch {}
    await until(() => left().length === 0)
    for (const c of mine) await c.gone
    await st.close()
    fs.rmSync(h, { recursive: true, force: true })
  }
}

test('#8453 照文件加入後，乾淨環境直接跑 start.sh：自己讀同資料夾的 relay.env，收信真的跑起來才說已啟動；再跑一次不重開', { skip: NO_PROC }, () => machine(async ({ st, node, run, pidOf }) => {
  const d = node('asn-relay-2', `ASN_RELAY_URL='${st.url}'\n`)
  const joined = await run('node', [path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', "小明's 助手"], { ASN_CLOUD_HOME: d })
  assert.equal(joined.status, 0, joined.err)
  const first = await run('bash', [path.join(d, 'start.sh')])
  assert.deepEqual([first.status, first.out, first.err], [0, `[asn] recv 已啟動（記錄：${path.join(d, 'recv.log')}）`, ''])
  const pid = pidOf(d)
  assert.ok(running(pid))
  assert.ok(await until(() => /whoami node=/.test(read(path.join(d, 'recv.log')))), read(path.join(d, 'recv.log')))
  assert.match(read(path.join(d, 'recv.log')), /recv starting node=cloudx-ch names=小明's 助手$/m)
  const again = await run('bash', [path.join(d, 'start.sh')])
  assert.deepEqual([again.status, again.out, again.err, pidOf(d)], [0, '', '', pid])
}))

test('#8453 relay.env 和環境變數都有：環境變數優先（舊名也算），空的不算有設；檔案裡照 shell 的寫法讀', { skip: NO_PROC }, () => machine(async ({ st, h, node, run }) => {
  const d = node('asn-relay', `# 說明\nASN_RELAY_URL='${st.url}'\nASN_RELAY_ID='from-file'\nASN_CLOUD_NAMES='檔案裡的'\n  export ASN_CLOUD_HOME="$HOME/asn-relay/data"\nASN_CLOUD_ENGINE=claude`)
  const r = await run('bash', [path.join(d, 'start.sh')], { IRORI_RELAY_ID: 'from-env', ASN_CLOUD_NAMES: '阿華', ASN_RELAY_URL: '', ASN_RELAY_KEY: FAKE_KEY })
  assert.equal(r.status, 0, r.err)
  assert.match(read(path.join(h, 'asn-relay/data/recv.log')), /recv starting node=from-env names=阿華$/m)
  assert.ok(await until(() => st.rosters.length > 0))
  assert.deepEqual(st.rosters[0].agents.map(a => [a.name, a.engine]), [['阿華', 'claude']])
}))

test('#8453 收信沒啟動成功：start.sh 不說已啟動、印出原因、結束碼不是 0；拿到鎖才死的也算沒成功', { skip: NO_PROC }, () => machine(async ({ st, node, run }) => {
  const d = node('asn-relay', `ASN_RELAY_URL='${st.url}'\nASN_RELAY_ID='cloudx'\n`)
  const noKey = await run('bash', [path.join(d, 'start.sh')])
  assert.deepEqual([noKey.status, noKey.out], [1, ''])
  assert.match(noKey.err, /recv 沒有啟動成功[^]*還沒有節點金鑰/)
  fs.writeFileSync(path.join(d, 'recv.mjs'), `import fs from 'node:fs'\nimport { cfg } from './lib.mjs'\nfs.writeFileSync(cfg.recvPid, String(process.pid))\nsetTimeout(() => { console.error('開到一半壞掉'); process.exit(4) }, 300)\n`)
  const late = await run('bash', [path.join(d, 'start.sh')])
  assert.deepEqual([late.status, late.out], [1, ''])
  assert.match(late.err, /開到一半壞掉/)
}))

test('#8453 同一台放兩個節點，pid 檔的號碼剛好是另一個節點的程式：不當成自己的，照常啟動；自己用相對路徑開的還認得', { skip: NO_PROC }, () => machine(async ({ node, open, run, pidOf, settings }) => {
  const a = node('asn-relay'), b = node('asn-relay-2')
  const other = open('node', ['../asn-relay/recv.mjs'], settings(a), b)
  const watching = open('node', ['../asn-relay/watch.mjs'], settings(a), b)
  assert.ok(await until(() => pidOf(a) === other.pid && pidOf(a, 'watch.pid') === watching.pid), other.err + watching.err)

  fs.writeFileSync(path.join(b, 'recv.pid'), String(other.pid))
  const started = await run('bash', [path.join(b, 'start.sh')], settings(b))
  assert.deepEqual([started.status, started.err], [0, ''])
  assert.match(started.out, /recv 已啟動/)
  assert.notEqual(pidOf(b), other.pid)
  assert.ok(running(pidOf(b)))
  fs.writeFileSync(path.join(b, 'watch.pid'), String(watching.pid))
  const second = open('node', [path.join(b, 'watch.mjs')], settings(b))
  assert.ok(await until(() => pidOf(b, 'watch.pid') === second.pid || second.exitCode !== null))
  assert.equal(second.exitCode, null, second.err)

  for (const [file, said] of [['recv.mjs', '另一個 recv 正在執行'], ['watch.mjs', '另一個 watch 正在執行']]) {
    const same = await run('node', [path.join(a, file)], settings(a))
    assert.deepEqual([same.status, same.err], [3, said])
  }
  const kept = await run('bash', [path.join(a, 'start.sh')], settings(a))
  assert.deepEqual([kept.status, kept.out, kept.err, pidOf(a)], [0, '', '', other.pid])
}))

test('#8453 start.sh --loop：另一個節點的 --loop 不算自己的，照常看守；同一個節點的第二個 --loop 直接結束', { skip: NO_PROC }, () => machine(async ({ node, open, run, pidOf, settings }) => {
  const a = node('asn-relay'), b = node('asn-relay-2')
  const other = open('bash', ['../asn-relay/start.sh', '--loop'], settings(a), b)
  assert.ok(await until(() => /recv 已啟動/.test(other.out)), other.err)
  fs.writeFileSync(path.join(b, 'start.pid'), String(other.pid))
  const loop = open('bash', [path.join(b, 'start.sh'), '--loop'], settings(b))
  assert.ok(await until(() => /recv 已啟動/.test(loop.out) || loop.exitCode !== null))
  assert.equal(loop.exitCode, null)
  assert.ok(running(pidOf(b)))
  const again = open('bash', [path.join(a, 'start.sh'), '--loop'], settings(a))
  await until(() => again.exitCode !== null || pidOf(a, 'start.pid') === again.pid)
  assert.deepEqual([again.exitCode, again.out, pidOf(a, 'start.pid')], [0, '', other.pid])
}))

const deadHome = (node, url) => {
  const d = node('asn-relay', `ASN_RELAY_URL='${url}'\nASN_RELAY_ID='old'\nASN_CLOUD_NAMES='小明'\nASN_CLOUD_JOINED='1'\n`)
  fs.writeFileSync(path.join(d, 'relay.key'), DEAD_KEY, { mode: 0o600 })
  fs.writeFileSync(path.join(d, 'recv.halt'), 'x')
  return d
}
const keptKeys = d => fs.readdirSync(d).filter(f => f.startsWith('relay.key.')).map(f => path.join(d, f))

test('#8453 金鑰被撤銷後直接重跑 claim.mjs：舊金鑰改名留底、清掉 recv.halt、給新設備碼；等核准時舊的收信又寫了 recv.halt 也會清掉', () => machine(async ({ st, node, run }) => {
  const d = deadHome(node, st.url), claim = (...a) => run('node', [path.join(d, 'claim.mjs'), ...a], { ASN_CLOUD_HOME: d })
  const asked = await claim('--name', '小明', '--no-wait')
  assert.equal(asked.status, 6, asked.err)
  assert.match(asked.out, /^DEVICE_CODE ABCD-2345 /m)
  assert.match(asked.err, /原本的節點金鑰已經失效，改名留底成 relay\.key\.old-\d+，重新申請/)
  assert.deepEqual([fs.existsSync(path.join(d, 'relay.key')), fs.existsSync(path.join(d, 'recv.halt'))], [false, false])
  assert.deepEqual(keptKeys(d).map(read), [DEAD_KEY])
  if (process.platform !== 'win32') assert.equal(fs.statSync(keptKeys(d)[0]).mode & 0o777, 0o600)
  fs.writeFileSync(path.join(d, 'recv.halt'), 'x')
  const joined = await claim()
  assert.equal(joined.status, 0, joined.err)
  assert.equal(read(path.join(d, 'relay.key')), ISSUED_KEY)
  assert.equal(fs.existsSync(path.join(d, 'recv.halt')), false)
  assert.match(read(path.join(d, 'relay.env')), /^ASN_RELAY_ID='cloudx'$/m)
  assert.doesNotMatch(read(path.join(d, 'relay.env')), /ASN_CLOUD_JOINED/)
  const said = [asked, joined].map(r => r.out + r.err).join()
  assert.ok(!said.includes(DEAD_KEY) && !said.includes(ISSUED_KEY))
}))

test('#8453 用加入碼加入的頻道金鑰被撤銷：重跑 --join 一樣換新金鑰', () => machine(async ({ st, node, run }) => {
  const d = deadHome(node, st.url)
  const r = await run('node', [path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', '小明'], { ASN_CLOUD_HOME: d })
  assert.equal(r.status, 0, r.err)
  assert.deepEqual([read(path.join(d, 'relay.key')), keptKeys(d).map(read), fs.existsSync(path.join(d, 'recv.halt'))], [ISSUED_KEY, [DEAD_KEY], false])
}))

test('#8453 金鑰還有效、連不上、後台別的錯、防護頁的 401、環境變數的金鑰失效：都不動金鑰，說原因，也不申請', () => machine(async ({ st, node, run }) => {
  let status = 500, body = '{"error":"internal"}'
  const odd = http.createServer((q, s) => { st.reqs.push({ action: 'odd' }); s.writeHead(status, { connection: 'close' }); s.end(body) })
  await new Promise(r => odd.listen(0, '127.0.0.1', r))
  try {
    const d = deadHome(node, st.url), oddUrl = `http://127.0.0.1:${odd.address().port}`
    const same = async (env, key, code, why) => {
      fs.writeFileSync(path.join(d, 'relay.key'), key)
      for (const way of [['--name', '小明', '--no-wait'], ['--join', JOIN_CODE, '--name', '小明']]) {
        const r = await run('node', [path.join(d, 'claim.mjs'), ...way], { ASN_CLOUD_HOME: d, ...env })
        assert.deepEqual([r.status, r.out], [code, ''], r.err)
        assert.match(r.err, why)
        assert.ok(!r.err.includes(key))
        assert.deepEqual([read(path.join(d, 'relay.key')), keptKeys(d), fs.existsSync(path.join(d, 'recv.halt'))], [key, [], true])
      }
    }
    await same({}, FAKE_KEY, 3, /已經有節點金鑰了/)
    await same({ ASN_RELAY_URL: 'http://127.0.0.1:1' }, DEAD_KEY, 1, /金鑰沒有動：連不到後端主機 127\.0\.0\.1:1/)
    await same({ ASN_RELAY_URL: oddUrl }, DEAD_KEY, 1, /HTTP 500 internal.*金鑰沒有動/)
    status = 401; body = '<html>請先登入</html>'
    await same({ ASN_RELAY_URL: oddUrl }, DEAD_KEY, 1, /HTTP 401.*金鑰沒有動/)
    status = 200
    await same({ ASN_RELAY_URL: oddUrl }, DEAD_KEY, 1, /HTTP 200.*金鑰沒有動/)
    await same({ ASN_RELAY_KEY: 'dead-env-key' }, DEAD_KEY, 3, /環境變數 ASN_RELAY_KEY 的金鑰已經失效/)
    assert.deepEqual([st.claimStarts.length, st.claimPolls.length], [0, 0])
  } finally { odd.closeAllConnections(); await new Promise(r => odd.close(r)) }
}))

let w, server, turn = Promise.resolve()
before(async () => {
  if (skip) return
  w = await world()
  keepUntilEnd(w.db)
  server = http.createServer(async (req, res) => {
    const reply = turn.then(() => w.handle(new Request('http://relay.test/relay' + new URL(req.url, 'http://x').search, { headers: { 'x-relay-key': req.headers['x-relay-key'] } })))
    turn = reply.catch(() => {})
    const r = await reply.catch(e => new Response(JSON.stringify({ error: e.message }), { status: 500 }))
    res.writeHead(r.status, { 'content-type': 'application/json', connection: 'close' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
})
after(() => { server?.closeAllConnections(); server?.close() })

test('#8453 room.mjs read --tail：讀到最新的 20 則，已讀位置不動；住兩位時各自都對，指定或不指定名字都一樣；不加 --tail 照舊讀未讀', { skip }, () => machine(async ({ node, run, settings }) => {
  const d = node('asn-relay')
  await w.ok('roster', post({ as: 'key-cloud' }, { agents: ['阿華', '阿美'].map(name => ({ name, status: 'idle' })) }))
  const { id: long } = await w.ok('group_create', post(phone, { name: '很長的', ai: [] }))
  const { id: short } = await w.ok('group_create', post(phone, { name: '很短的', ai: [] }))
  for (const room of [long, short]) await w.ok('group_ai_add', post(phone, { room, keys: ['cld5d6~阿華', 'cld5d6~阿美'] }))
  for (let i = 1; i <= 50; i++) await w.ok('room_post', post(phone, { room: long, body: `第 ${i} 句` }))
  await w.ok('room_post', post(phone, { room: short, body: '只有一句' }))
  await w.db.exec(`update relay.room_members set read_seq = case when member = 'cld5d6~阿華' then 3 else 9 end where room_id = '${long}'`)
  const reads = async () => (await w.db.query(`select room_id, member, read_seq from relay.room_members where member like 'cld5d6~%' order by 1, 2`)).rows
  const newest = async room => (await w.db.query(`select seq from relay.room_messages where room_id = '${room}' order by seq desc limit 20`)).rows.map(r => Number(r.seq)).reverse()
  const seqs = async (...a) => {
    const r = await run('node', [path.join(d, 'room.mjs'), 'read', '--room', ...a], settings(d, { ASN_RELAY_URL: `http://127.0.0.1:${server.address().port}`, ASN_RELAY_KEY: 'key-cloud', ASN_RELAY_ID: CLD, ASN_CLOUD_NAMES: '阿華,阿美' }))
    assert.equal(r.status, 0, r.err)
    return [...r.out.matchAll(/^#(\d+) /gm)].map(m => Number(m[1]))
  }
  const was = await reads(), want = await newest(long)
  assert.equal(want.length, 20)
  for (const who of [[], ['--as', '阿華'], ['--as', '阿美']]) {
    assert.deepEqual(await seqs(long, '--tail', ...who), want)
    assert.deepEqual(await seqs(short, '--tail', ...who), await newest(short))
  }
  assert.deepEqual(await reads(), was)
  assert.equal((await seqs(long, '--as', '阿美'))[0], 10)
  assert.notDeepEqual(await reads(), was)
}))
