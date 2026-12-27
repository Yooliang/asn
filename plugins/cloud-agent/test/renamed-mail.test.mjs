import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, doc, install, runNode, sleep, tmp } from './_helpers.mjs'

const idOf = n => `00000000-0000-0000-0000-00000000000${n}`
const mail = (n, to_agent) => ({ id: idOf(n), trust: 'owner', from_node: 'W', from_agent: '乙', to_agent, created_at: '2026-12-26T00:00:00Z', body: `第 ${n} 封` })

async function world(fn) {
  const d = tmp(), st = await startFakeRelay({ node: 'cloudx' })
  install(d)
  st.partnerIdOf = key => `p_${key.slice(0, 20)}`
  const envOf = names => cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_CLOUD_NAMES: names })
  const put = (...mails) => fs.writeFileSync(path.join(d, 'inbox.jsonl'), mails.map(m => JSON.stringify(m) + '\n').join(''))
  const until = async (names, file, args, ready) => {
    const c = spawn(process.execPath, [path.join(d, file)], { env: envOf(names), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const closed = new Promise(ok => c.on('close', ok))
    let out = ''
    c.stdout.on('data', x => (out += x))
    try { for (let i = 0; i < 100 && !ready(out); i++) await sleep(100) } finally { c.kill(); await closed }
    assert.ok(ready(out), out)
    return out
  }
  const log = path.join(d, 'recv.log')
  const recv = async names => { fs.rmSync(log, { force: true }); await until(names, 'recv.mjs', [], () => fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('partner ids ready')) }
  const listed = async (names, ...args) => {
    const r = await runNode([path.join(d, 'inbox.mjs'), ...args], envOf(names))
    return Object.fromEntries([...r.stdout.matchAll(/收件=(.+?) 時間=[^\n]*\n(?:(?!<<<)[^\n]*\n)*<<<外部信件 編號=\S+(\d) /g)].map(m => [m[2], m[1]]))
  }
  const json = async names => (await runNode([path.join(d, 'inbox.mjs'), '--json'], envOf(names))).stdout.trim().split('\n').map(l => JSON.parse(l))
  try { await fn({ d, put, recv, listed, json, until }) } finally { await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

test('改名前寄給舊名字的信，改名後列在同一位名下，不會算給第一位；真的不認得的才算給第一位', () => world(async ({ put, listed }) => {
  put(mail(1, '小真'), mail(2, '小明'), mail(3, '小華'), mail(4, '陌生人'), mail(5, null))
  assert.deepEqual(await listed('小真,小明→小華'), { 1: '小真', 2: '小華（信上寫 小明）', 3: '小華', 4: '小真（信上寫 陌生人）', 5: '（未指定）' })
  assert.deepEqual(await listed('小真,小明→小華', '--agent', '小華'), { 2: '小華（信上寫 小明）', 3: '小華' })
  assert.deepEqual(Object.keys(await listed('小真,小明→小華', '--agent', '小真')), ['1', '4', '5'])
  assert.equal((await listed('小真,小明→小華,小明'))[2], '小明')
  assert.deepEqual(Object.keys(await listed('小真,小明→小華,小明', '--agent', '小華')), ['3'])
}))

test('看門通知：改名前寄給舊名字的信，叫的是改了名的那一位', () => world(async ({ put, until }) => {
  put(mail(2, '小明'), mail(4, '陌生人'))
  const out = await until('小真,小明→小華', 'watch.mjs', [], o => (o.match(/NEW_MAIL/g) ?? []).length === 2)
  assert.deepEqual([...out.matchAll(/ to=(\S+)/g)].map(m => m[1]), ['小華', '小真'])
}))

test('登記過之後拿掉箭頭、再改一次名，舊名字的信還是同一位的；新來的取了那個舊名字，之後就算新來的', () => world(async ({ d, put, recv, listed }) => {
  put(mail(1, '小真'), mail(2, '小明'), mail(3, '小華'))
  await recv('小真,小明→小華')
  assert.deepEqual(await listed('小真,小華'), { 1: '小真', 2: '小華（信上寫 小明）', 3: '小華' })
  await recv('小真,小華')
  assert.deepEqual(await listed('小真,小華'), { 1: '小真', 2: '小華（信上寫 小明）', 3: '小華' })
  await recv('小真,小華→小芳')
  assert.deepEqual(await listed('小真,小芳'), { 1: '小真', 2: '小芳（信上寫 小明）', 3: '小芳（信上寫 小華）' })
  await recv('小真,小芳,小明')
  assert.deepEqual(await listed('小真,小芳,小明'), { 1: '小真', 2: '小明', 3: '小芳（信上寫 小華）' })
  assert.deepEqual(await listed('小真,小芳'), { 1: '小真', 2: '小真（信上寫 小明）', 3: '小芳（信上寫 小華）' })
  const file = path.join(d, 'partner.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), node: 'other' }))
  assert.deepEqual(await listed('小真,小芳'), { 1: '小真', 2: '小真（信上寫 小明）', 3: '小真（信上寫 小華）' })
}))

test('信裡寫給誰照原樣留著，只有列在誰名下跟著改；說明文件也這樣寫', () => world(async ({ put, json }) => {
  put(mail(2, '小明'))
  assert.equal((await json('小真,小明→小華'))[0].to_agent, '小明')
  assert.match(doc, /改名前寄給舊名字的信/)
}))
