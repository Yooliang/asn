import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { startFakeRelay, FAKE_KEY, U } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, runNode, sleep, tmp } from './_helpers.mjs'

const NO_FULL_DISK = process.platform === 'win32' ? '這個系統沒有單一檔案大小上限可以借用' : false
const read = f => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
const until = async (ok, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (ok()) return true; await sleep(50) } return false }

const LOCAL_ONLY = `const real = fetch\nglobalThis.fetch = (u, o) => (String(u).startsWith('http://127.') ? real(u, o) : Promise.reject(new Error('只連本機')))`
async function home(work, { names = '小真', pre = LOCAL_ONLY } = {}) {
  const st = await startFakeRelay({ node: 'cloudx' }), d = tmp()
  install(d)
  fs.writeFileSync(path.join(d, 'pre.mjs'), pre)
  const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: names, ASN_RECV_POLL_MS: '300' })
  const args = file => ['--import', pathToFileURL(path.join(d, 'pre.mjs')).href, path.join(d, file)]
  const started = []
  const recv = (fullAt = 0) => {
    const c = fullAt
      ? spawn('bash', ['-c', `trap '' XFSZ; ulimit -f ${fullAt}; exec "$0" "$@"`, process.execPath, ...args('recv.mjs')], { env, stdio: 'ignore' })
      : spawn(process.execPath, args('recv.mjs'), { env, windowsHide: true, stdio: 'ignore' })
    const stop = async () => { c.kill(); if (c.exitCode === null && !c.signalCode) await new Promise(r => c.on('close', r)) }
    started.push(stop)
    return stop
  }
  try { await work({ st, d, env, recv, run: (file, ...rest) => runNode([...args(file), ...rest], env), inbox: () => read(path.join(d, 'inbox.jsonl')) }) }
  finally { for (const stop of started) await stop(); await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

test('#8439 磁碟快滿、信只寫得進去一半：不跟後台說收到，清出空間後整封收得回來，收件匣裡沒有半封', { skip: NO_FULL_DISK }, async () => {
  await home(async ({ st, d, recv, inbox }) => {
    st.mail(1, { body: '先收到的' })
    const long = '長信'.repeat(3000)
    let stop = recv()
    assert.ok(await until(() => st.mails[0].acked))
    await stop()
    const before = inbox()
    st.mail(2, { body: long })
    stop = recv(8)
    assert.ok(await until(() => /write failed/.test(read(path.join(d, 'recv.log')))), read(path.join(d, 'recv.log')))
    await sleep(400)
    await stop()
    assert.equal(st.mails[1].acked, false)
    assert.equal(inbox(), before)
    stop = recv()
    assert.ok(await until(() => st.mails[1].acked))
    await stop()
    assert.deepEqual(inbox().trim().split('\n').map(l => JSON.parse(l).body), ['先收到的', long])
  })
})

test('#8439 設定檔寫不完：原本那份留著，也不留暫存檔', { skip: NO_FULL_DISK }, async () => {
  const d = tmp()
  install(d)
  try {
    fs.writeFileSync(path.join(d, 'rooms.json'), '{"原本":1}')
    fs.writeFileSync(path.join(d, 'w.mjs'), `import { writeAtomic } from './lib.mjs'\ntry { writeAtomic(process.argv[2], 'x'.repeat(20000)); console.log('寫好了') } catch (e) { console.log(e.code) }`)
    const c = spawn('bash', ['-c', `trap '' XFSZ; ulimit -f 8; exec "$0" "$@"`, process.execPath, path.join(d, 'w.mjs'), path.join(d, 'rooms.json')], { env: cleanEnv({ ASN_CLOUD_HOME: d }) })
    let said = ''
    c.stdout.on('data', x => (said += x))
    await new Promise(r => c.on('close', r))
    assert.equal(said.trim(), 'EFBIG')
    assert.equal(read(path.join(d, 'rooms.json')), '{"原本":1}')
    assert.deepEqual(fs.readdirSync(d).filter(f => f.endsWith('.tmp')), [])
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('#8439 同一則群組訊息叫到「阿明」和「阿明二號」：給完整編號就認那一則，兩則都認領得了、標得掉', async () => {
  await home(async ({ d, run }) => {
    const ids = ['room:g1:5:cloudx~阿明', 'room:g1:5:cloudx~阿明二號']
    fs.writeFileSync(path.join(d, 'inbox.jsonl'), ids.map(id => JSON.stringify({ id, room: 'g1', seq: 5, body: '兩位都看' })).join('\n') + '\n')
    for (const id of ids) {
      assert.deepEqual([(await run('inbox.mjs', '--claim', id)).stdout.trim(), (await run('inbox.mjs', '--done', id)).stdout.trim()], [`claimed ${id}`, `done ${id}`])
    }
    assert.match((await run('inbox.mjs')).stdout, /沒有未處理的信/)
    assert.match((await run('inbox.mjs', '--claim', 'room:g1:5')).stdout, /前綴不唯一/)
  }, { names: '阿明,阿明二號' })
})

test('#8439 附件：上次只存到一半的，下次重新下載，不說已經存好；完整的不重抓', async () => {
  const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(40_000, 65)])
  let asked = 0
  const files = http.createServer((q, s) => {
    if (q.url.includes('attach_url')) return s.end(JSON.stringify({ url: `https://127.0.0.1:${files.address().port}/f`, name: '合約.pdf', mime: 'application/pdf', bytes: pdf.length }))
    asked++
    s.end(pdf)
  })
  await new Promise(r => files.listen(0, '127.0.0.1', r))
  try {
    await home(async ({ d, env, run }) => {
      env.ASN_RELAY_URL = `http://127.0.0.1:${files.address().port}`
      const file = path.join(d, 'attachments', `${U(7).slice(0, 8)}-合約.pdf`)
      fs.mkdirSync(path.dirname(file))
      fs.writeFileSync(file, pdf.subarray(0, 24_576))
      for (const downloads of [1, 1]) {
        const r = await run('attach.mjs', '--id', U(7))
        assert.deepEqual([r.status, r.stdout.trim(), asked], [0, `saved ${file}`, downloads], r.stderr)
        assert.ok(fs.readFileSync(file).equals(pdf))
      }
      assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)])
      const out = path.join(d, '自己選的.pdf')
      fs.writeFileSync(out, '本來就有')
      assert.match((await run('attach.mjs', '--id', U(7), '--out', out)).stderr, /不覆蓋/)
      assert.equal(read(out), '本來就有')
    }, { pre: `const real = fetch\nglobalThis.fetch = (u, o) => real(String(u).replace('https://127.', 'http://127.'), o)` })
  } finally { files.closeAllConnections(); files.close() }
})

test('#8439 門鈴第一次加入被拒、連線沒斷：寫進記錄，隔一下重連再加入', async () => {
  const pre = `import fs from 'node:fs'
const real = fetch
globalThis.fetch = (u, o) => (String(u).startsWith('http://127.') ? real(u, o) : Promise.resolve(new Response('export const ANON_KEY = "k"')))
globalThis.WebSocket = class {
  constructor() { setTimeout(() => this.onopen?.(), 5) }
  send(raw) {
    const m = JSON.parse(raw), log = process.env.ASN_CLOUD_HOME + '/joins'
    if (m.event !== 'phx_join') return
    fs.appendFileSync(log, 'x')
    const status = fs.readFileSync(log, 'utf8').length > 1 ? 'ok' : 'error'
    setTimeout(() => this.onmessage?.({ data: JSON.stringify({ topic: m.topic, event: 'phx_reply', payload: { status, response: {} } }) }), 5)
  }
  close() {}
}`
  await home(async ({ d, recv }) => {
    const stop = recv(), log = () => read(path.join(d, 'recv.log'))
    assert.ok(await until(() => /doorbell joined/.test(log())), log())
    await stop()
    assert.match(log(), /doorbell down \(join refused\); retry in 1000ms/)
    assert.equal(read(path.join(d, 'joins')), 'xx')
  }, { pre })
})
