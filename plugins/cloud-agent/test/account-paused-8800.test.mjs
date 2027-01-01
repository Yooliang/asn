import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { sourceText } from '../build.mjs'
import { pollSource, runNode, runPython, sleep } from './_helpers.mjs'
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
  const real = w.st.extra
  w.st.extra = (action, args) => action === 'inbox' ? PAUSED : real?.(action, args)
  const late = await poll()
  assert.deepEqual([late.code, late.error, fs.existsSync(halt)], [4, 'tenant_inactive', false], '這一輪問過身分之後才停用')
  assert.match(late.note, /這個帳號目前停用中/)
  w.st.extra = () => PAUSED
  const sent = await runPython(['-c', 'import io, sys; sys.path.insert(0, sys.argv.pop(1)); sys.stdin = io.StringIO("內文"); import poll; sys.exit(poll.command(["send", "w/W-政策", "--no-reply"]))', home], w.env(home))
  assert.equal(sent.stderr.trim(), '沒有送出：這個帳號目前停用中，恢復後要再送一次')
  w.st.extra = () => [401, { error: 'unauthorized', reason: 'unknown' }]
  assert.deepEqual([(await poll()).code, fs.existsSync(halt)], [5, true])
}))

test('#8800 停用時自己寄信、貼群組、回報頻道：說停用中、這次沒有送出，恢復後要再送', () => scene(async ({ w, home }) => {
  const channels = path.join(home, 'channels.json')
  fs.writeFileSync(channels, JSON.stringify([{ key: 'c1', name: '頻道', self: true }]))
  w.group('g1'); pause(w)
  const env = w.env(home)
  const said = async (run, ...args) => { const r = await run(args, env); assert.notEqual(r.status, 0); return r.stderr }
  assert.match(await said(runNode, path.join(home, 'send.mjs'), '--to', 'w/W-政策', '--body', '內文', '--no-reply'), /停用中.*這封沒有寄出，恢復後要再寄一次/)
  assert.match(await said(runNode, path.join(home, 'room.mjs'), 'post', '--room', 'g1', '--as', '小真', '--body', '內文'), /停用中.*這則沒有貼出去，恢復後要再貼一次/)
  assert.match(await said(runNode, path.join(home, 'claim.mjs'), '--channels', channels), /回報頻道清單失敗（這個帳號目前停用中/)
}))

test('#8800 金鑰不認得兩次、中間變成帳號停用、再不認得兩次：不算連續三次，不停住', () => scene(async ({ w, home, halt, start, log }) => {
  w.pair('dm-1')
  const kid = await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  const no = [401, { error: 'unauthorized', reason: 'unknown' }], turns = [no, no, PAUSED, no, no], real = w.st.extra
  w.st.extra = (action, args) => action === 'inbox' && turns.length ? turns.shift() : real?.(action, args)
  await until(() => !turns.length || fs.existsSync(halt), '五次都問完', 60_000)
  await sleep(500)
  assert.deepEqual([fs.existsSync(halt), kid.exitCode], [false, null], log())
}))

const NO_REASON = [401, { error: 'unauthorized' }], REVOKED = [401, { error: 'unauthorized', reason: 'revoked' }]

test('#8825 已經停住以後才遇到停用：不說金鑰不認得、本機的信留著、繼續等；之後說被移除才清', () => scene(async ({ w, home, halt, start, log, hot }) => {
  w.pair('dm-1')
  const kid = await start()
  await until(() => stateOf(home, 'dm-1'), '入座')
  w.say('dm-1', '停用前')
  await until(() => fs.existsSync(hot), '收到')
  let answer = NO_REASON, asked = 0
  w.st.extra = action => { if (action === 'whoami' && answer === PAUSED) asked++; return answer }
  await until(() => fs.existsSync(halt), '停住', 60_000)
  answer = PAUSED
  await until(() => asked > 12 || kid.exitCode !== null, '停用時照樣等', 60_000)
  assert.deepEqual([kid.exitCode, fs.existsSync(hot)], [null, true], log())
  assert.doesNotMatch(log(), /不認得這把金鑰/)
  answer = REVOKED
  await until(() => kid.exitCode !== null, '結束')
  assert.equal(fs.existsSync(hot), false, log())
}))

test('#8825 poll.py 已經停住以後才遇到停用：不記成金鑰不認得，之後說被移除照樣清掉本機的信', () => scene(async ({ w, home, halt, hot }) => {
  fs.writeFileSync(path.join(home, 'poll.py'), pollSource().replace(/raise RuntimeError\("wire relay_key[^\n]*/, `return ${JSON.stringify(FAKE_KEY)}`) + '\n')
  for (const f of ['ledger_rules.py', 'ledger_files.py', 'ledger_mail.py']) fs.writeFileSync(path.join(home, f), sourceText(`muse/${f}`))
  const poll = () => runPython([path.join(home, 'poll.py')], w.env(home))
  w.pair('dm-1')
  await poll()
  w.say('dm-1', '停用前')
  await poll()
  assert.equal(fs.existsSync(hot), true)
  fs.writeFileSync(halt, 'x')
  w.st.extra = () => PAUSED
  assert.doesNotMatch((await poll()).stderr, /不認得這把金鑰/)
  assert.equal(fs.existsSync(hot), true)
  w.st.extra = () => REVOKED
  await poll()
  assert.equal(fs.existsSync(hot), false)
}))

test('#8825 停用時回報帳號：說停用中，不只給 HTTP 401', () => scene(async ({ w, home }) => {
  fs.appendFileSync(path.join(home, 'relay.env'), 'ASN_CLOUD_VENDOR=claude\nASN_CLOUD_ACCOUNT=a@example.com\n')
  pause(w)
  const r = await runNode([path.join(home, 'claim.mjs'), '--report'], w.env(home))
  assert.equal(r.status, 1)
  assert.match(r.stderr, /帳號回報失敗（這個帳號目前停用中/)
}))
