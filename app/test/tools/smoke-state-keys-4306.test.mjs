import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'

const smokeFile = name => fs.readFileSync(new URL(`../smoke/${name}`, import.meta.url), 'utf8')

const stateKeysRead = src => {
  const keys = new Set()
  for (const m of src.matchAll(/scenario\.state\.([A-Za-z_$][\w$]*)/g)) keys.add(m[1])
  for (const m of src.matchAll(/scenario\.state\[['"]([^'"]+)['"]\]/g)) keys.add(m[1])
  return keys
}

const stateValuesCompared = src => [...src.matchAll(/scenario\.state\.([A-Za-z_$][\w$]*) === '([^']*)'/g)].map(m => [m[1], m[2]])

const fakeTableParams = src => {
  const m = src.match(/export const fakeTable = \(\{([^}]*)\}/)
  assert.ok(m, '找不到 fakeTable 的參數列')
  return m[1].split(',').map(p => p.trim().split(/\s*=/)[0]).filter(Boolean)
}

const keysSetByScenarios = () => new Set(SCENARIOS.flatMap(s => Object.keys(s.state ?? {})))

test('#4306 假後台注入讀的狀態鍵，每一個都至少有一個冒煙場景會設', () => {
  const read = stateKeysRead(smokeFile('smoke-inject.mjs'))
  assert.ok(read.size >= 20, `應該讀得到注入表裡的狀態鍵，現在只有 ${read.size} 個`)
  const set = keysSetByScenarios()
  const orphans = [...read].filter(k => !set.has(k)).sort()
  assert.deepEqual(orphans, [], `smoke-inject.mjs 讀了沒有任何場景會設的狀態：${orphans.join('、')}；場景刪掉時，注入表裡只給它們用的分支與夾具要一起刪`)
})

test('#4306 假後台注入比對的狀態值，每一個都至少有一個冒煙場景會設成那個值', () => {
  const pairs = stateValuesCompared(smokeFile('smoke-inject.mjs'))
  assert.ok(pairs.length >= 1, '應該讀得到注入表裡的狀態值比對')
  const missing = pairs.filter(([k, v]) => !SCENARIOS.some(s => s.state?.[k] === v)).map(([k, v]) => `${k} === '${v}'`)
  assert.deepEqual(missing, [], `smoke-inject.mjs 比對了沒有任何場景會設的狀態值：${missing.join('、')}`)
})

test('#4306 夾具 fakeTable 收的狀態參數，每一個都至少有一個冒煙場景會設', () => {
  const params = fakeTableParams(smokeFile('smoke-fixtures.mjs'))
  assert.ok(params.length >= 1, '應該讀得到 fakeTable 的參數')
  const set = keysSetByScenarios()
  const orphans = params.filter(k => !set.has(k))
  assert.deepEqual(orphans, [], `fakeTable 收了沒有任何場景會設的狀態：${orphans.join('、')}`)
})

test('#4306 讀鍵的掃描認得注入表的三種寫法', () => {
  const src = "if (scenario.state.alpha) x()\nconst v = scenario.state['beta']\nif (scenario.state.gamma === 'g') y()"
  assert.deepEqual([...stateKeysRead(src)].sort(), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(stateValuesCompared(src), [['gamma', 'g']])
  assert.deepEqual(fakeTableParams('export const fakeTable = ({ signedIn = true, needsLogin = false } = {}) => ({})'), ['signedIn', 'needsLogin'])
})
