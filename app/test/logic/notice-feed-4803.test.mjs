import test from 'node:test'
import assert from 'node:assert/strict'
import { createFirstSeen, noticeFeed, LOCAL_MSG } from '../../ui/lib/notice/notice-feed.mjs'

const NOW = 1_800_000_000_000
const msg = (id, t, kind, extra = {}) => ({ k: 'them', id, t, kind, text: `${kind}\n內文`, ...extra })
const local = (key, t) => ({ key, kind: 'launch', title: key, ...(t ? { t } : {}) })

test('#4803 本機通知和後台通知排在同一條，照時間穿插；沒有時間的用第一次看到的時間', () => {
  const log = [msg('a', NOW - 5000, 'notice:other'), msg('b', NOW - 1000, 'notice:other')]
  const seen = createFirstSeen()
  const feed = noticeFeed(log, { locals: [local('local:notify:x', NOW - 3000), local('local:launch')], firstSeen: seen, now: NOW })
  assert.deepEqual(feed.map(m => m.id), ['a', 'local:notify:x', 'b', 'local:launch'])
  assert.equal(feed[3].k, LOCAL_MSG)
  const later = noticeFeed(log, { locals: [local('local:launch')], firstSeen: seen, now: NOW + 60_000 })
  assert.equal(later.at(-1).t, NOW, '第一次看到的時間不隨之後的重算而變')
})

test('#4803 本機通知消失後再出現，算新的一則；沒有的不佔位置', () => {
  const seen = createFirstSeen()
  noticeFeed([], { locals: [local('local:launch')], firstSeen: seen, now: NOW })
  assert.deepEqual(noticeFeed([], { locals: [], firstSeen: seen, now: NOW + 10 }), [])
  assert.equal(noticeFeed([], { locals: [local('local:launch')], firstSeen: seen, now: NOW + 20 })[0].t, NOW + 20)
})

test('#4803 按鈕在自己那一則裡：同一件事只有最新一則有鈕，舊的只剩字；沒有三則上限', () => {
  const log = [
    msg('l1', NOW - 9000, 'notice:login', { node: 'Q' }), msg('l2', NOW - 8000, 'notice:login', { node: 'Q' }),
    ...['A', 'B', 'C', 'D'].map((n, i) => msg(`q${i}`, NOW - 1000 * (i + 1), 'notice:quota', { node: n })),
  ]
  const feed = noticeFeed(log, { now: NOW })
  const withGo = feed.filter(m => m.go).map(m => m.id)
  assert.deepEqual(withGo.sort(), ['l2', 'q0', 'q1', 'q2', 'q3'])
  assert.equal(feed.find(m => m.id === 'l1').go, undefined)
  assert.equal(feed.length, log.length, '沒有任何一則被拿掉')
})

test('#4803 原因已經消失的通知留下字、去掉按鈕', () => {
  const log = [msg('l', NOW - 1000, 'notice:login', { node: 'Q' })]
  const feed = noticeFeed(log, { now: NOW, goOpts: { loginLost: () => false } })
  assert.deepEqual(feed.map(m => [m.id, m.go]), [['l', undefined]])
})

test('#4803 新設備：確定不用處理就整則拿掉；看不出來就留著；同一台只有最新一則有鈕', () => {
  const log = [msg('n1', NOW - 3000, 'notice:new_device', { node: 'Z' }), msg('n2', NOW - 2000, 'notice:new_device', { node: 'Z' }), msg('n3', NOW - 1000, 'notice:new_device', { node: 'Y' })]
  const pending = { Z: true, Y: false }
  const gone = noticeFeed(log, { now: NOW, goOpts: { newDevicePending: n => pending[n] } })
  assert.deepEqual(gone.map(m => [m.id, Boolean(m.go)]), [['n1', false], ['n2', true]])
  const unknown = noticeFeed(log, { now: NOW, goOpts: { newDevicePending: () => undefined } })
  assert.deepEqual(unknown.map(m => [m.id, Boolean(m.go)]), [['n1', false], ['n2', true], ['n3', true]])
})

test('#4803 等你選的那種通知：名單上找得到那位才有「前往對話」', () => {
  const log = [msg('w', NOW - 1000, 'notice:waiting', { node: 'N', about: 'p1' })]
  assert.equal(noticeFeed(log, { now: NOW, goOpts: { chatState: () => null } })[0].go, undefined)
})
