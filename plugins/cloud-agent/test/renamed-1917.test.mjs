import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cleanEnv, doc, install, pollSource, runNode, runPython, sleep, tmp } from './_helpers.mjs'
import { fakeRelay } from './_fake-relay.mjs'

const NODE = 'cloudx', WAS = '小雲', NOW = '小雨'
let d
beforeEach(() => { d = tmp(); install(d) })
afterEach(() => fs.rmSync(d, { recursive: true, force: true }))
const file = name => path.join(d, name)
const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'))
const until = async (what, check) => { for (let i = 0; i < 100; i++) { const got = await check(); if (got) return got; await sleep(100) } assert.fail(`等不到：${what}`) }
const renamed = (names, former = {}) => fs.writeFileSync(file('renamed.json'), JSON.stringify({ node: NODE, names, former }))
const envOf = extra => cleanEnv({ ASN_CLOUD_HOME: d, ASN_CLOUD_NAMES: WAS, ASN_CLOUD_ENGINE: 'claude', ASN_RELAY_ID: NODE, ASN_RELAY_KEY: 'key-cloud', ASN_RELAY_ANON_KEY: 'fake-anon', ASN_RECV_POLL_MS: '200', PYTHONIOENCODING: 'utf-8', ...extra })
const script = (code, env = envOf()) => runNode(['--input-type=module', '-e', `const lib = await import(${JSON.stringify(pathToFileURL(file('lib.mjs')).href)}), data = await import(${JSON.stringify(pathToFileURL(file('report-data.mjs')).href)});\n${code}`], env)
const mail = (id, to_agent, from_node = 'w') => fs.appendFileSync(file('inbox.jsonl'), JSON.stringify({ id, from_node, from_agent: 'a', to_agent, expects_reply: true, body: 'x', received_at: new Date().toISOString() }) + '\n')

async function receiving(env, work) {
  const c = spawn(process.execPath, [file('recv.mjs')], { env: envOf(env), stdio: 'ignore', windowsHide: true })
  try { return await work() } finally { c.kill(); await new Promise(r => c.on('close', r)) }
}

const HOOKS = JSON.parse(doc.match(/```json\n(\{\n  "hooks": \{[\s\S]*?\n\})\n```/)[1]).hooks
async function asDocSays(command, input) {
  const c = spawn('sh', ['-c', command.replaceAll('$HOME_DIR', d).replaceAll('<名字>', WAS)], { env: cleanEnv({}), windowsHide: true })
  c.stdin.end(JSON.stringify(input))
  await new Promise(r => c.on('close', r))
}

test('照文件裝的掛勾沒帶節點代號：改名後，登入失效記在新名字下', { skip: process.platform === 'win32' }, async () => {
  fs.writeFileSync(file('relay.env'), `ASN_RELAY_URL='http://127.0.0.1:9'\nASN_RELAY_ID='${NODE}'\nASN_CLOUD_NAMES='${WAS}'\n`)
  renamed({ [WAS]: NOW })
  await asDocSays(HOOKS.StopFailure[0].hooks[0].command, { hook_event_name: 'StopFailure', error: 'authentication_failed', transcript_path: file('talk.jsonl') })
  await until('記下', () => fs.existsSync(file('report.json')) && read('report.json')[NOW]?.limit?.login)
  assert.deepEqual(Object.keys(read('report.json')), [NOW])
})

test('別的節點留下的改名紀錄不採用', async () => {
  fs.writeFileSync(file('relay.env'), "ASN_RELAY_ID='other'\n")
  renamed({ [WAS]: NOW })
  assert.equal((await script('console.log(lib.cfg.names.join())', envOf({ ASN_RELAY_ID: '' }))).stdout.trim(), WAS)
})

test('好幾支掛勾同時記，一筆都不能少；poll.py 改名同時搬也一樣', async () => {
  const writer = k => script(`for (let i = 0; i < 25; i++) data.noteLimit('w${k}-' + i, { login: true })`)
  fs.writeFileSync(file('poll.py'), pollSource() + '\n')
  fs.writeFileSync(file('mover.py'), "import poll\nfor i in range(40):\n    poll.keep_name(f'm{i}', f'm{i+1}')\n")
  fs.writeFileSync(file('report.json'), JSON.stringify({ m0: { mark: '原本的' } }))
  const done = await Promise.all([...[1, 2, 3, 4].map(writer), runPython([file('mover.py')], envOf({ ASN_RELAY_URL: 'http://127.0.0.1:9' }))])
  for (const r of done) assert.equal(r.status, 0, r.stderr)
  const all = read('report.json')
  assert.equal(Object.keys(all).filter(k => k.startsWith('w')).length, 100)
  assert.deepEqual(all.m40, { mark: '原本的' })
  assert.equal(fs.existsSync(file('report.json.lock')), false)
})

test('住兩位、其中一位改過名：寄到舊名字的信由那一位說明，不會由別人代說', async () => {
  const two = { ASN_CLOUD_NAMES: `${WAS},小風` }
  renamed({ 小風: NOW }, { 小風: NOW })
  mail('11111111-1111-4111-8111-111111111111', '小風')
  mail('22222222-2222-4222-8222-222222222222', WAS, 'w2')
  assert.equal((await runNode([file('report.mjs'), 'limit', '--as', NOW], envOf(two))).status, 0)
  const world = await fakeRelay({ send: () => [200, { id: 'sent' }] })
  try {
    await receiving({ ...two, ASN_RELAY_URL: world.url }, async () => { await until('說明寄出', () => world.of('send').length); await sleep(700) })
    assert.deepEqual(world.of('send').map(c => [c.body.to_node, c.body.from_agent]), [['w', NOW]])
  } finally { world.close() }
})

test('先用箭頭改過名、又在 ASN 改一次：寄到最早那個名字的信還是算給同一位', async () => {
  renamed({ 小風: NOW }, { 小風: NOW })
  fs.writeFileSync(file('partner.json'), JSON.stringify({ node: NODE, ids: {}, former: { 小花: '小風' } }))
  const r = await script("console.log(['小花', '小芳', '小風', '小雨', '小雲', '不認得', undefined].map(to_agent => lib.ownerOf({ to_agent })).join())", envOf({ ASN_CLOUD_NAMES: `${WAS},小芳→小風` }))
  assert.equal(r.stdout.trim(), [NOW, NOW, NOW, NOW, WAS, WAS, WAS].join())
})

test('先在 ASN 改過名、之後自己又用箭頭改一次：以自己寫的為準，前兩個名字都還認得', async () => {
  renamed({ 小風: NOW }, { 小風: NOW })
  const r = await script("console.log([lib.cfg.names.join(), ...['小風', '小雨', '小霧'].flatMap(x => [lib.nameOf(x), lib.heldNameOf(x), lib.ownerOf({ to_agent: x })])].join())", envOf({ ASN_CLOUD_NAMES: `${WAS},小風→小霧` }))
  assert.equal(r.stdout.trim(), [WAS, ...Array(10).fill('小霧')].join())
})

test('改名後 --as、--from 還寫舊名字：群組發言和寄信都用新名字', async () => {
  renamed({ [WAS]: NOW }, { [WAS]: NOW })
  const world = await fakeRelay({ room_post: () => [200, { seq: 1 }], send: () => [200, { id: 'sent' }] })
  try {
    const env = envOf({ ASN_RELAY_URL: world.url })
    const post = await runNode([file('room.mjs'), 'post', '--room', 'r', '--body', '好', '--as', WAS], env)
    assert.equal(post.status, 0, post.stderr)
    const send = await runNode([file('send.mjs'), '--to', 'w', '--body', '好', '--no-reply', '--from', WAS], env)
    assert.equal(send.status, 0, send.stderr)
    assert.deepEqual([world.of('room_post')[0].body.as_agent, world.of('send')[0].body.from_agent], [NOW, NOW])
  } finally { world.close() }
})

test('兩位互換名字：掛勾照當初寫的名字認人', async () => {
  const two = { ASN_CLOUD_NAMES: `${WAS},小風`, ASN_CLOUD_HOOK_NAME: WAS }
  renamed({ [WAS]: '小風', 小風: WAS })
  const c = spawn(process.execPath, [file('claude-hook.mjs')], { env: envOf(two), windowsHide: true })
  c.stdin.end(JSON.stringify({ hook_event_name: 'StopFailure', error: 'authentication_failed' }))
  await new Promise(r => c.on('close', r))
  assert.deepEqual(Object.keys(read('report.json')), ['小風'])
})
