import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { sourceText } from '../build.mjs'
import { pollSource, runNode, runPython } from './_helpers.mjs'
import { linesOf, stateOf, until, world } from './_ledger-world.mjs'

const PAUSED = [401, { error: 'unauthorized', reason: 'unknown', code: 'tenant_inactive' }]
const pause = w => { let asked = 0; const real = w.st.extra; w.st.extra = () => { asked++; return PAUSED }; return { asked: () => asked, over: () => { w.st.extra = real } } }

async function scene(act) {
  const w = await world({}), home = w.home(), kids = []
  const halt = path.join(home, 'recv.halt')
  const start = async () => {
    const kid = spawn(process.execPath, [path.join(home, 'recv.mjs')], { env: w.env(home, { ASN_RECV_POLL_MS: '100' }), stdio: 'ignore' })
    kids.push(kid)
    return kid
  }
  const log = () => { try { return fs.readFileSync(path.join(home, 'recv.log'), 'utf8') } catch { return '' } }
  try { await act({ w, home, halt, start, log, hot: path.join(home, 'ledger/rooms/dm-1.jsonl') }) } finally {
    for (const kid of kids) kid.kill('SIGKILL')
    await w.st.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
}

test('#8800 收信途中帳號停用：不停住、說停用、本機的信留著；恢復後不用人處理就收到新信', () => scene(async ({ w, home, halt, start, log, hot }) => {
  w.pair('dm-1')
  const kid = await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  w.say('dm-1', '停用前')
  await until(() => fs.existsSync(hot), '收到')
  const paused = pause(w)
  await until(() => log().split('這個帳號目前停用中').length > 4, '連續好幾次都說停用', 40_000)
  assert.deepEqual([fs.existsSync(halt), kid.exitCode, fs.existsSync(hot)], [false, null, true])
  assert.doesNotMatch(log(), /金鑰無效|已被移除/)
  paused.over()
  w.say('dm-1', '恢復後')
  await until(() => linesOf(hot).some(r => r.body === '恢復後' || r.msg?.body === '恢復後'), '自己接上', 60_000)
  assert.equal(kid.exitCode, null)
}))

test('#8800 帳號停用時才啟動：等著，恢復後自己開始收', () => scene(async ({ w, home, halt, start, log }) => {
  w.pair('dm-1')
  const paused = pause(w), kid = await start()
  await until(() => paused.asked() > 1 && /這個帳號目前停用中/.test(log()), '問過不只一次')
  assert.deepEqual([fs.existsSync(halt), kid.exitCode], [false, null])
  paused.over()
  await until(() => stateOf(home, 'dm-1'), '入座', 30_000)
}))

test('#8800 帳號停用時重跑 claim.mjs：金鑰還是原來那把，說明停用中，不申請新的', () => scene(async ({ w, home }) => {
  const key = path.join(home, 'relay.key')
  fs.writeFileSync(key, FAKE_KEY, { mode: 0o600 })
  pause(w)
  for (const way of [['--name', '小真', '--no-wait'], ['--join', 'abcdefgh12345678', '--name', '小真']]) {
    const { ASN_RELAY_KEY: _, ...env } = w.env(home)
    const r = await runNode([path.join(home, 'claim.mjs'), ...way], env)
    assert.deepEqual([r.status, r.stdout], [1, ''], r.stderr)
    assert.match(r.stderr, /這個帳號目前停用中.*金鑰沒有動/)
    assert.equal(fs.readFileSync(key, 'utf8'), FAKE_KEY)
    assert.deepEqual(fs.readdirSync(home).filter(f => f.startsWith('relay.key.')), [])
  }
}))

test('#8800 poll.py：停用時這一輪結束、不留停收記號，下一輪恢復就收得到；真的不認得照舊停住', () => scene(async ({ w, home, halt }) => {
  fs.writeFileSync(path.join(home, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key[^\n]*/, `return ${JSON.stringify(FAKE_KEY)}`) + '\n')
  for (const f of ['ledger_rules.py', 'ledger_files.py', 'ledger_mail.py']) fs.writeFileSync(path.join(home, f), sourceText(`muse/${f}`))
  const poll = async () => { const r = await runPython([path.join(home, 'poll.py')], w.env(home)); return { code: r.status, ...JSON.parse(r.stdout.trim().split('\n').at(-1)) } }
  w.pair('dm-1')
  const paused = pause(w)
  const said = await poll()
  assert.deepEqual([said.code, said.error, fs.existsSync(halt)], [4, 'tenant_inactive', false])
  assert.match(said.note, /這個帳號目前停用中/)
  paused.over()
  assert.equal((await poll()).code, 0)
  w.st.extra = () => [401, { error: 'unauthorized', reason: 'unknown' }]
  assert.deepEqual([(await poll()).code, fs.existsSync(halt)], [5, true])
}))
