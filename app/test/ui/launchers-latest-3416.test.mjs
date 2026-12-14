import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const src = fs.readFileSync(new URL('../../ui/pages/m/use-peers-settings.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const from = src.indexOf('let lchRun = 0'), to = src.indexOf('function pickLaunchDevice(', from)
const settle = () => new Promise(r => setImmediate(r))
const OLD = { pc: { platform: null } }
const NEW = { pc: { platform: 'windows' } }

function phone({ loaded = false, machines = {} } = {}) {
  assert.ok(from >= 0 && to > from, '找不到讀各台設定的那一段')
  const lchData = { machines, loaded, error: '' }
  const rounds = []
  const deps = {
    lchData, machinesByNode: m => m, launchErrorText: () => '查不到',
    mobileLaunchApi: { launchers: () => new Promise((resolve, reject) => rounds.push({ resolve, reject })) },
  }
  const load = new Function(...Object.keys(deps), `${src.slice(from, to)}\nreturn loadLaunchers`)(...Object.values(deps))
  return { lchData, rounds, load }
}

test('#3416_舊一輪的回應比新的晚到_不蓋掉新資料', async () => {
  const p = phone()
  const first = p.load(), second = p.load()
  p.rounds[1].resolve(NEW)
  await second
  p.rounds[0].resolve(OLD)
  await first
  assert.deepEqual(p.lchData.machines, NEW)
  assert.equal(p.lchData.loaded, true)
})

test('#3416_舊一輪的失敗晚到_不抹掉新一輪讀到的', async () => {
  const p = phone()
  const first = p.load(), second = p.load()
  p.rounds[1].resolve(NEW)
  await second
  p.rounds[0].reject(new Error('offline'))
  await first
  assert.deepEqual(p.lchData.machines, NEW)
  assert.equal(p.lchData.loaded, true)
  assert.equal(p.lchData.error, '')
})

test('#3416_舊一輪先回來_等它的人要等到新一輪有結果', async () => {
  const p = phone()
  let seen
  const first = p.load().then(() => { seen = p.lchData.loaded })
  const second = p.load()
  p.rounds[0].resolve(OLD)
  await settle()
  assert.equal(seen, undefined)
  assert.deepEqual(p.lchData.machines, {})
  p.rounds[1].resolve(NEW)
  await Promise.all([first, second])
  assert.equal(seen, true)
  assert.deepEqual(p.lchData.machines, NEW)
})
