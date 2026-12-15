// #2038 PR-5：relay-bell 門鈴改走事件中心——多個處理器共用一個底層 listener、順序＝訂閱順序、接線守門
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { HUB_MIGRATED } from '../../ui/lib/core/rust-events.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const list = jsSource('ui/pages/list/list.js')

test('hub 上訂 4 個 relay-bell 處理器：一聲門鈴各跑 1 次、順序＝訂閱順序、底層只有 1 個 listener', async () => {
  const recs = []
  const hub = createEventHub({ listen: (evt, fn) => { recs.push({ evt, fn }); return Promise.resolve(() => {}) } })
  const got = []
  for (const n of ['pull', 'secret', 'perm', 'term']) hub.on('relay-bell', () => got.push(n))
  await hub.ready()
  assert.equal(recs.filter(r => r.evt === 'relay-bell').length, 1, '底層 listener 只能有 1 個')
  recs[0].fn({ payload: null })
  assert.deepEqual(got, ['pull', 'secret', 'perm', 'term'])
})

test('relay-bell 已登記為搬進 hub 的事件', () => {
  assert.ok(HUB_MIGRATED.includes('relay-bell'))
})

test('接線：list.js、m.js 不再直接 listen relay-bell（relay-report-bell 不在此列）', () => {
  assert.ok(!/listen\('relay-bell'/.test(list))
})

test('接線：list.js 只剩頂層 1 個門鈴接收處（帳號切換的門鈴 asn#2723 起在 Rust），排在 await core.ready() 之前', () => {
  const calls = [...list.matchAll(/core(?:\.hub)?\.on\('relay-bell'/g)]
  assert.equal(calls.length, 1)
  const top = list.indexOf("core.on('relay-bell'")
  const ready = list.indexOf('await core.ready()', top)
  assert.ok(top > 0 && ready > top, "core.on('relay-bell') 必須在 await core.ready() 之前，否則第一聲門鈴可能漏掉")
})
