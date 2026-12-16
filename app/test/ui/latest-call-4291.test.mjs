import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { latestCall } from '../../ui/lib/core/latest-call.mjs'
import { createPacedQuery } from '../../ui/lib/core/paced-query.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const gate = () => { let go, fail; const p = new Promise((res, rej) => { go = res; fail = rej }); return { p, go, fail } }

test('#4291 第 14 項 兩輪回應倒序到達：舊的晚到不蓋掉新的', async () => {
  const gates = [gate(), gate()]
  let n = 0
  const got = []
  const call = latestCall({ fetch: () => gates[n++].p, apply: v => got.push(v), fail: e => got.push('失敗:' + e.message) })
  const first = call()
  const second = call()
  gates[1].go('新')
  await second
  gates[0].go('舊')
  await first
  assert.deepEqual(got, ['新'])
})

test('#4291 第 14 項 舊一輪的失敗晚到，不抹掉新一輪已收的資料', async () => {
  const gates = [gate(), gate()]
  let n = 0
  const got = []
  const call = latestCall({ fetch: () => gates[n++].p, apply: v => got.push(v), fail: e => got.push('失敗:' + e.message) })
  const first = call()
  const second = call()
  gates[1].go('新')
  await second
  gates[0].fail(new Error('逾時'))
  await first
  assert.deepEqual(got, ['新'])
})

test('#4291 第 14 項 新一輪失敗、舊一輪成功晚到：只認最後一次（失敗）', async () => {
  const gates = [gate(), gate()]
  let n = 0
  const got = []
  const call = latestCall({ fetch: () => gates[n++].p, apply: v => got.push(v), fail: e => got.push('失敗:' + e.message) })
  const first = call()
  const second = call()
  gates[1].fail(new Error('連不上'))
  await second
  gates[0].go('舊')
  await first
  assert.deepEqual(got, ['失敗:連不上'])
})

test('#4291 第 14 項 舊一輪的呼叫端等到的是最新一輪的結果，呼叫時帶的選項只給自己這輪', async () => {
  const gates = [gate(), gate()]
  let n = 0
  const opts = []
  const call = latestCall({ fetch: () => gates[n++].p, apply: (v, o) => opts.push([v, o.tag]), fail: () => {} })
  const first = call({ tag: 'a' })
  const second = call({ tag: 'b' })
  gates[0].go('舊')
  gates[1].go('新')
  await Promise.all([first, second])
  assert.deepEqual(opts, [['新', 'b']])
})

test('#4291 第 14 項 電腦版 refreshLaunchers：舊回應倒序到達不蓋掉新資料，也不動被擋的間隔判斷', async () => {
  const src = read('pages/list/launch-state.mjs')
  const a = src.indexOf('let launchersDelay'), b = src.indexOf('let launchersBellAt')
  assert.ok(a >= 0 && b > a)
  const gates = [gate(), gate()]
  let n = 0
  const env = {
    createPacedQuery, latestCall, listShown: async () => true, LAUNCHERS_HIDDEN_POLL_MS: 1, LAUNCHERS_LIST_POLL_MS: 1,
    launchApi: { launchers: () => gates[n++].p },
    splitMachines: body => ({ launchers: { [body]: 1 }, machines: { [body]: 2 } }),
    remoteLaunchers: { value: null }, remoteMachines: { value: null },
    isAuthDenied: e => e.message === '被擋', nextLaunchersDelay: (cur, err) => (err ? cur + 1 : 1),
  }
  const page = new Function(...Object.keys(env), src.slice(a, b).replace(/^export /gm, '') + '\nreturn { refreshLaunchers, delay: () => launchersDelay }')(...Object.values(env))
  const first = page.refreshLaunchers()
  const second = page.refreshLaunchers()
  gates[1].go('新')
  await second
  gates[0].fail(new Error('被擋'))
  await first
  assert.deepEqual(Object.keys(env.remoteLaunchers.value), ['新'])
  assert.equal(page.delay(), 1)
})

test('#4291 第 14 項 接線：手機頁與電腦版都走同一個只認最後一次的出口，進設備頁時電腦版重查各台', () => {
  assert.match(read('pages/m/use-peers-settings.mjs'), /latestCall\(\{[\s\S]*?mobileLaunchApi\.launchers\(\)/)
  assert.ok(!/lchRun/.test(read('pages/m/use-peers-settings.mjs')))
  assert.match(read('pages/list/launch-state.mjs'), /latestCall\(\{\s*fetch: \(\) => launchApi\.launchers\(\)/)
  const open = read('pages/list/chat-open.mjs')
  assert.match(open, /key === 'devices'\) \{ void replacePace\.wake\(\); void launchersPace\.wake\(\) \}/)
  assert.match(open, /ui\.panel\.setting === 'devices'\) \{ void replacePace\.wake\(\); void launchersPace\.wake\(\) \}/)
})
