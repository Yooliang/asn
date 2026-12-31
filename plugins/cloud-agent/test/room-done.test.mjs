import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { startFakeRelay, FAKE_KEY, JOIN_CODE } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, runNode, sleep, tmp } from './_helpers.mjs'

const mailOf = (seq, name) => ({ id: `room:g1:${seq}:cloudx~${name}`, room: 'g1', seq, trust: 'member', from_node: 'W~乙', from_agent: '乙', to_agent: name, created_at: '2026-12-24T00:00:00Z', body: `第 ${seq} 則` })
const box = (d, mails) => fs.writeFileSync(path.join(d, 'inbox.jsonl'), mails.map(m => JSON.stringify(m) + '\n').join(''))
const envOf = (d, extra = {}) => cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: 'http://127.0.0.1:9/relay', ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: '小真', ...extra })
const withHome = async fn => { const d = tmp(); install(d); try { await fn(d) } finally { fs.rmSync(d, { recursive: true, force: true }) } }

for (const name of ['小真', '小真 B', "O'Neil 甲", '甲/乙', '😀'.repeat(60)]) {
  test(`群組訊息：照清單印的編號就能認領、標記完成（${[...name].slice(0, 8).join('')}）`, () => withHome(async d => {
    box(d, [mailOf(4, name), mailOf(41, name)])
    const env = envOf(d, { ASN_CLOUD_NAMES: name })
    const sh = cmd => spawnSync('bash', ['-c', `"$0" "$1" ${cmd}`, process.execPath, path.join(d, 'inbox.mjs')], { env, encoding: 'utf8' })
    const listed = sh('').stdout
    const ids = [...listed.matchAll(/^收件=.* 編號=(.+)$/gm)].map(m => m[1])
    assert.equal(ids.length, 2, listed)
    assert.equal(sh(`--claim ${ids[0]}`).status, 0)
    assert.match(sh(`--claim ${ids[0]}`).stdout, /別人正在處理/)
    assert.match(sh('').stdout, /\[處理中\]/)
    assert.equal(sh(`--done ${ids[0]}`).status, 0)
    assert.deepEqual(fs.readdirSync(path.join(d, 'processing')), [])
    const left = sh('').stdout
    assert.doesNotMatch(left, /第 4 則/)
    assert.match(left, /第 41 則/)
  }))
}

test('一般信件照舊只在外部資料區塊印編號', () => withHome(async d => {
  box(d, [{ id: '00000000-0000-0000-0000-000000000001', from_node: 'W', body: '信' }])
  const r = await runNode([path.join(d, 'inbox.mjs')], envOf(d))
  assert.equal(r.stdout.match(/編號=/g).length, 1)
}))

test('看門通知的群組編號完整，一次來兩則分得出來', () => withHome(async d => {
  box(d, [mailOf(4, '小真'), mailOf(5, '小真 B')])
  const c = spawn(process.execPath, [path.join(d, 'watch.mjs')], { env: envOf(d) })
  let out = ''
  c.stdout.on('data', x => (out += x))
  for (let i = 0; i < 80 && (out.match(/NEW_MAIL/g) ?? []).length < 2; i++) await sleep(100)
  const closed = new Promise(ok => c.on('close', ok))
  c.kill()
  await closed
  assert.match(out, /^NEW_MAIL id=room:g1:4:cloudx~小真 to=/m)
  assert.match(out, /^NEW_MAIL id='room:g1:5:cloudx~小真 B' to=/m)
}))

test('room.mjs 沒給 --as：用自己在那個群組裡的名字；被擋下時講原因', () => withHome(async d => {
  const st = await startFakeRelay({ node: 'cloudx' })
  try {
    st.room('g1', ['cloudx~小明', 'cloudx~小真'])
    st.room('g2', ['cloudx~舊名'])
    st.room('g3', ['cloudx', 'cloudx~小真'])
    const env = envOf(d, { ASN_RELAY_URL: st.url, ASN_CLOUD_NAMES: '小華,小真,小明' })
    const room = (...a) => runNode([path.join(d, 'room.mjs'), ...a], env)
    for (const [g, as] of [['g1', '小真'], ['g2', '舊名'], ['g3', undefined]]) {
      assert.equal((await room('read', '--room', g)).status, 0, g)
      assert.equal((await room('post', '--room', g, '--body', '收到')).status, 0, g)
      assert.equal(st.posts.at(-1).as_agent, as, g)
    }
    await room('post', '--room', 'g1', '--body', 'x', '--as', '小明')
    assert.equal(st.posts.at(-1).as_agent, '小明')
    const no = await room('post', '--room', 'g9', '--body', 'x')
    assert.equal(no.status, 4)
    assert.match(no.stderr, /not_member：你不在這個群組/)
  } finally { await st.close() }
}))

test('check.mjs 缺設定時只印一句原因', () => withHome(async d => {
  const r = await runNode([path.join(d, 'check.mjs')], envOf(d, { ASN_RELAY_ID: '' }))
  assert.equal(r.status, 2)
  assert.equal(r.stderr.trim(), 'ASN_RELAY_ID 沒設或格式不對')
}))

for (const [how, args] of [['設備碼', []], ['加入碼', ['--join', JOIN_CODE]]]) test(`${how}加入時用了自訂資料夾：寫進 relay.env，之後載入設定就找得到`, () => withHome(async d => {
  const st = await startFakeRelay({ node: 'cloudx' })
  try {
    st.approveAfter = 1
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    assert.equal((await runNode([path.join(d, 'claim.mjs'), '--name', '小真', ...args], env)).status, 0)
    const { ASN_CLOUD_HOME: _, ...bare } = env
    box(d, [mailOf(1, '小真')])
    const r = spawnSync('bash', ['-c', 'set -a; . "$1/relay.env"; set +a; "$0" "$1/inbox.mjs"', process.execPath, d], { env: { ...bare, HOME: path.join(d, 'none') }, encoding: 'utf8' })
    assert.match(r.stdout, /第 1 則/)
  } finally { await st.close() }
}))

for (const [how, args] of [['設備碼', []], ['加入碼', ['--join', JOIN_CODE]]]) test(`${how}加入時名字裡的逗號不會拆成兩位夥伴`, () => withHome(async d => {
  const st = await startFakeRelay({ node: 'cloudx' })
  try {
    st.approveAfter = 1
    assert.equal((await runNode([path.join(d, 'claim.mjs'), '--name', '家裡, 雜事', ...args], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }))).status, 0)
    const names = /^ASN_CLOUD_NAMES='(.*)'$/m.exec(fs.readFileSync(path.join(d, 'relay.env'), 'utf8'))[1]
    assert.deepEqual(names.split(','), ['家裡， 雜事'])
  } finally { await st.close() }
}))

test('加入碼用過了：說明斷在半路時要先撤銷那一台', () => withHome(async d => {
  const st = await startFakeRelay({ node: 'cloudx' })
  try {
    st.joinTaken = true
    const r = await runNode([path.join(d, 'claim.mjs'), '--join', JOIN_CODE, '--name', '小真'], cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url }))
    assert.equal(r.status, 4)
    assert.match(r.stderr, /先在「設備」頁點開這一台、按「撤銷」/)
  } finally { await st.close() }
}))

for (const cut of [false, true]) test(`設備碼過期：${cut ? '等的時候斷過線，才說要先撤銷那一台' : '一直連得上，只叫人重跑'}`, () => withHome(async d => {
  const st = await startFakeRelay({ node: 'cloudx' })
  let open = true
  try {
    const env = cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url })
    const run = (...a) => runNode([path.join(d, 'claim.mjs'), '--name', '小真', ...a], env)
    st.approveAfter = 99
    assert.equal((await run('--no-wait')).status, 6)
    const file = fs.readdirSync(d).map(n => path.join(d, n)).find(f => f.endsWith('.json') && fs.readFileSync(f, 'utf8').includes('device-code-secret-123'))
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), expires_at: Date.now() + 3000 }))
    if (cut) { open = false; await st.close() }
    const r = await run()
    assert.equal(r.status, 4, r.stderr)
    assert.match(r.stderr, /設備碼過期了/)
    assert.equal(/按「撤銷」/.test(r.stderr), cut)
    assert.equal(fs.existsSync(file), false)
  } finally { if (open) await st.close() }
}))

test('room.mjs read：用哪個名字、只看最後幾則，照實告訴後台', () => withHome(async d => {
  const st = await startFakeRelay({ node: 'cloudx' })
  try {
    st.room('g1', ['cloudx~小真'])
    st.room('g3', ['cloudx'])
    const env = envOf(d, { ASN_RELAY_URL: st.url })
    const asked = async (...a) => {
      assert.equal((await runNode([path.join(d, 'room.mjs'), 'read', '--room', ...a], env)).status, 0)
      const { room, as_agent, limit } = st.reqs.findLast(q => q.action === 'room_read').query
      return [room, as_agent, limit]
    }
    assert.deepEqual(await asked('g1'), ['g1', '小真', undefined])
    assert.deepEqual(await asked('g3', '--tail'), ['g3', undefined, '20'])
    const no = await runNode([path.join(d, 'room.mjs'), 'read'], env)
    assert.deepEqual([no.status, no.stderr.trim()], [1, '缺少 --room'])
  } finally { await st.close() }
}))
