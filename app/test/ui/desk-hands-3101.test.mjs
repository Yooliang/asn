// 名單大手另外拿內容（#3101）的防護：讀不到、額度歸零、正在看的那位、不疊著讀。其餘 #3101 的情境在 desk-ask.test.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import { BELL_ASKS } from '../../ui/lib/notice/desk-hands.mjs'
import { HALF_MINUTE, PID, PID2, away1, away2, offer, own1, own2, remoteRow, rounds, start } from '../helpers/desk-ask-rig.mjs'

test('#3101 本機某一位讀框丟錯：後面的人和別台照樣分紅黃；換了別種錯誤照樣記得到', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const a = start(t, { friend: null, roster: [own1, own2, away1], hands: true })
  let why = '讀畫面逾時'
  a.local.offer = async id => {
    if (id === PID) throw new Error(why)
    return { ...offer(), complete: false }
  }
  a.world.requests = [remoteRow({ complete: false })]
  await rounds(a, 3)
  assert.deepEqual([a.ask.handOf(own2), a.ask.handOf(away1), a.seen.listed], ['danger', 'danger', 1])
  assert.equal(warn.mock.callCount(), 1, '同一句只記一次')
  why = '終端服務沒回應'
  await rounds(a, 2)
  assert.equal(warn.mock.callCount(), 2)
})

test('#3101 在等的人變少：門鈴的額度也歸零', async t => {
  const a = start(t, { friend: null, roster: [away1, away2], hands: true })
  a.world.requests = []
  await rounds(a)
  for (let i = 0; i < 6; i++) { await a.bell(); await rounds(a, HALF_MINUTE) }
  assert.equal(a.seen.listed, 1 + BELL_ASKS)
  await a.rosterIs([away1])
  await rounds(a, HALF_MINUTE)
  assert.equal(a.seen.listed, 1 + BELL_ASKS, '少了人不用主動問')
  for (let i = 0; i < 6; i++) { await a.bell(); await rounds(a, HALF_MINUTE) }
  assert.equal(a.seen.listed, 1 + BELL_ASKS * 2)
})

test('#3101 正在看的是自己這台那一位：名單這邊不再讀一次', async t => {
  const a = start(t, { friend: own1, roster: [own1, own2], hands: true })
  await rounds(a, 2)
  assert.deepEqual([PID, PID2].map(id => a.seen.offered.filter(x => x === id).length), [2, 2])
})

test('#3101 正在看的是別台那一位：名單這邊不再向後台問一次', async t => {
  const a = start(t, { friend: away1, roster: [away1], hands: true })
  await rounds(a)
  assert.equal(a.seen.listed, 0)
})

test('#3101 上一次還沒讀完：下一輪不再疊上去', async t => {
  const a = start(t, { friend: null, roster: [own1], hands: true })
  a.local.offer = id => { a.seen.offered.push(id); return new Promise(() => {}) }
  await rounds(a, 3)
  assert.deepEqual(a.seen.offered, [PID])
})
