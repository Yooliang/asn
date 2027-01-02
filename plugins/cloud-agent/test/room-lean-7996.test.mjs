import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, pollSource, runPython, sleep, tmp } from './_helpers.mjs'

const ME = 'cloudx~小真'
const now = () => new Date().toISOString().replace('Z', '123+00:00')
const say = (st, room, body, for_me) => st.roomMsg(room, { for_me, body, at: now() })
const bodies = d => { try { return fs.readFileSync(path.join(d, 'inbox.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).body) } catch { return [] } }
const cursors = d => { try { return JSON.parse(fs.readFileSync(path.join(d, 'rooms.json'), 'utf8')) } catch { return {} } }

async function until(what, ok) {
  for (let i = 0; i < 150; i++) { if (ok()) return; await sleep(100) }
  assert.fail(`等不到：${what}`)
}

async function recvRunner(d, env, st) {
  install(d)
  const c = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env, stdio: 'ignore', windowsHide: true })
  const gone = new Promise(ok => c.on('close', ok))
  const lists = () => st.reqs.filter(q => q.action === 'room_list').length
  return {
    async turns(n) { const from = lists(); await until(`再收 ${n} 輪`, () => lists() >= from + n + 1) },
    async stop() { c.kill(); await gone },
  }
}

async function pollRunner(d, env) {
  fs.writeFileSync(path.join(d, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key\(\)[^"]*"\)/, `return '${FAKE_KEY}'`) + '\n')
  return {
    async turns(n) { for (let i = 0; i < n; i++) { const r = await runPython([path.join(d, 'poll.py')], env); assert.equal(r.status, 0, r.stderr) } },
    async stop() {},
  }
}

async function world(start, work) {
  const st = await startFakeRelay({ node: 'cloudx' }), d = tmp()
  const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: '小真', ASN_RECV_POLL_MS: '150' })
  const readsSince = from => st.reqs.slice(from).filter(q => q.action === 'room_read').map(q => new URLSearchParams(q.query).get('room'))
  let runner
  try {
    for (const id of ['r-a', 'r-b', 'r-c']) { st.room(id, [ME]); say(st, id, '以前的', false) }
    runner = await start(d, env, st)
    await runner.turns(2)
    await work({ st, d, turns: runner.turns, readsSince })
    for (const q of st.reqs.filter(q => q.action === 'room_read')) assert.ok(new URLSearchParams(q.query).has('since'), '不帶 since 後台會把已讀往前推')
  } finally { await runner?.stop(); await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

for (const [name, start] of [['recv.mjs', recvRunner], ['poll.py', pollRunner]]) {
  test(`${name}：沒有新訊息的群組一輪都不讀；有人說話只讀那一個，讀過就停`, () => world(start, async ({ st, d, turns, readsSince }) => {
    let from = st.reqs.length
    await turns(3)
    assert.deepEqual(readsSince(from), [])
    from = st.reqs.length
    say(st, 'r-b', '跟我無關', false)
    await turns(3)
    assert.deepEqual(readsSince(from), ['r-b'])
    from = st.reqs.length
    say(st, 'r-c', '點名小真', true)
    await turns(3)
    assert.deepEqual(readsSince(from), ['r-c'])
    assert.deepEqual(bodies(d), ['點名小真'])
    assert.deepEqual(cursors(d), { [`r-a|${ME}`]: 1, [`r-b|${ME}`]: 2, [`r-c|${ME}`]: 2 })
  }))

  test(`${name}：後台沒說最新到第幾則，照舊去讀，點名照收`, () => world(start, async ({ st, d, turns, readsSince }) => {
    for (const r of st.rooms) r.oldList = true
    const from = st.reqs.length
    say(st, 'r-a', '點名小真', true)
    await turns(2)
    assert.deepEqual([...new Set(readsSince(from))].sort(), ['r-a', 'r-b', 'r-c'])
    assert.deepEqual(bodies(d), ['點名小真'])
  }))
}
