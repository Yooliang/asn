import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, pollSource, runPython, sleep, tmp } from './_helpers.mjs'

const ago = hours => new Date(Date.now() - hours * 3_600_000).toISOString().replace('Z', '123+00:00')

function seed(st) {
  st.room('r-new', ['cloudx~小真'])
  st.rooms.at(-1).mine[0].read_seq = 0
  st.roomMsg('r-new', { for_me: true, body: '睡著時點名', at: ago(3) })
  st.room('r-old', ['cloudx~小真'])
  st.rooms.at(-1).mine[0].read_seq = 1
  st.roomMsg('r-old', { for_me: true, body: '已讀過的', at: ago(1) })
  st.roomMsg('r-old', { for_me: true, body: '兩天前點名', at: ago(48) })
  st.roomMsg('r-old', { for_me: true, body: '剛剛點名', at: ago(1) })
  st.roomMsg('r-old', { for_me: false, body: '沒點名', at: ago(1) })
  st.room('r-legacy', ['cloudx~小真'])
  st.roomMsg('r-legacy', { for_me: true, body: '後台沒給已讀位置', at: ago(1) })
}
const bodies = d => { try { return fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).body).sort() } catch { return [] } }
const want = ['剛剛點名', '睡著時點名']

async function world(work) {
  const st = await startFakeRelay({ node: 'cloudx' }), d = tmp()
  const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: '小真', ASN_RECV_POLL_MS: '200' })
  try { await work(st, d, env) } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

const twice = run => world(async (st, d, env) => {
  seed(st)
  await run(d, env, st)
  assert.deepEqual(bodies(d), want)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'rooms.json'), 'utf8')), { 'r-new|cloudx~小真': 1, 'r-old|cloudx~小真': 4, 'r-legacy|cloudx~小真': 1 })
  st.roomMsg('r-legacy', { for_me: true, body: '之後的照收', at: ago(48) })
  await run(d, env, st)
  assert.deepEqual(bodies(d), [...want, '之後的照收'].sort())
})

const failedFirst = run => world(async (st, d, env) => {
  seed(st)
  for (const status of [500, 429]) {
    st.roomReadStatus = status
    const from = st.reqs.length
    await run(d, env, st)
    assert.ok(st.reqs.slice(from).some(q => q.action === 'room_read'), `${status}：這輪要真的去讀`)
    assert.deepEqual(bodies(d), [])
  }
  st.roomReadStatus = 200
  await run(d, env, st)
  assert.deepEqual(bodies(d), want)
})

const longAway = run => world(async (st, d, env) => {
  st.room('r-busy', ['cloudx~小真'])
  st.rooms.at(-1).mine[0].read_seq = 0
  for (let i = 1; i <= 230; i++) st.roomMsg('r-busy', { for_me: true, body: `第 ${i} 則`, at: ago(1) })
  await run(d, env, st)
  const got = bodies(d)
  assert.equal(got.length, 200)
  assert.ok(got.includes('第 31 則') && !got.includes('第 30 則'))
})

const quietRoom = run => world(async (st, d, env) => {
  st.room('r-quiet', ['cloudx~小真'])
  st.roomMsg('r-quiet', { for_me: true, body: '看過的', at: ago(1) })
  await run(d, env, st)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'rooms.json'), 'utf8')), { 'r-quiet|cloudx~小真': 1 })
})

async function runRecv(d, env, st) {
  install(d)
  const lists = () => st.reqs.filter(q => q.action === 'room_list').length
  const before = lists()
  const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env, stdio: 'ignore', windowsHide: true })
  for (let i = 0; i < 80 && lists() === before; i++) await sleep(100)
  await sleep(700)
  const closed = new Promise(ok => c.on('close', ok))
  c.kill()
  await closed
}

async function runPoll(d, env) {
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`) + '\n')
  const r = await runPython([path.join(d, 'poll.py')], env)
  assert.equal(r.status, 0, r.stderr)
}

for (const [name, run] of [['recv.mjs', runRecv], ['poll.py', runPoll]]) {
  test(`${name}：第一次看到群組，從已讀位置收起、只收一天內的點名，不重複`, () => twice(run))
  test(`${name}：第一次讀群組沒成功，下一輪恢復後一樣只收一天內的點名`, () => failedFirst(run))
  test(`${name}：第一次看到群組，最多往回 200 則`, () => longAway(run))
  test(`${name}：第一次看到的群組沒有新訊息，也先記下位置`, () => quietRoom(run))
}
