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

async function twice(run) {
  const st = await startFakeRelay({ node: 'cloudx' }), d = tmp()
  try {
    seed(st)
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: '小真', ASN_RECV_POLL_MS: '200' })
    await run(d, env)
    assert.deepEqual(bodies(d), want)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'rooms.json'), 'utf8')), { 'r-new|cloudx~小真': 1, 'r-old|cloudx~小真': 4, 'r-legacy|cloudx~小真': 1 })
    st.roomMsg('r-legacy', { for_me: true, body: '之後的照收', at: ago(48) })
    await run(d, env)
    assert.deepEqual(bodies(d), [...want, '之後的照收'].sort())
  } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

test('recv.mjs：第一次看到群組，從已讀位置收起、只收一天內的點名，不重複', () => twice(async (d, env) => {
  install(d)
  const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env, stdio: 'ignore', windowsHide: true })
  const before = bodies(d).length
  for (let i = 0; i < 80 && bodies(d).length === before; i++) await sleep(100)
  await sleep(700)
  const closed = new Promise(ok => c.on('close', ok))
  c.kill()
  await closed
}))

test('poll.py：第一次看到群組，從已讀位置收起、只收一天內的點名，不重複', () => twice(async (d, env) => {
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`) + '\n')
  const r = await runPython([path.join(d, 'poll.py')], env)
  assert.equal(r.status, 0, r.stderr)
}))
