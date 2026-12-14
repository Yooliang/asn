// 兩種「進度」各有自己的名字（#2773 第 4 項收斂單第 3 張）：開新夥伴＝launchProgressView（mobile-launch.mjs），
// 管理夥伴視窗＝opProgressView（partner-ops.mjs）。以前兩個都叫 progressView、簽章不同：import 錯邊時
// progressView(null, { op }) 會把 { op } 當成「名單上出現了」，畫面直接說「已經開好了，可以直接對話」。
// 兩道保護：①名字不同，import 舊名字拿不到東西；②launchProgressView 只認 appeared === true，就算拿錯了也不說開好了。
// 還原驗證：把 appeared === true 改回 if (appeared) → 「錯用」那案紅；任何一邊又改回叫 progressView → 「名字」那案紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as launch from '../../ui/lib/mobile/mobile-launch.mjs'
import * as ops from '../../ui/lib/partner/partner-ops.mjs'

test('名字：兩邊都不再匯出 progressView，各自匯出帶用途的名字', () => {
  assert.equal('progressView' in launch, false, 'mobile-launch.mjs 不該再有 progressView')
  assert.equal('progressView' in ops, false, 'partner-ops.mjs 不該再有 progressView')
  assert.equal(typeof launch.launchProgressView, 'function')
  assert.equal(typeof ops.opProgressView, 'function')
})

test('錯用：把管理視窗的引數傳給開新夥伴的進度，不得說「已經開好了」', () => {
  for (const op of ['close', 'rename', 'handover', 'resume', 'model']) {
    const v = launch.launchProgressView(null, { op, sentAt: 1, now: 2 })
    assert.notEqual(v.phase, 'done', op)
    assert.doesNotMatch(v.text, /已經開好/, op)
  }
  // 其他「看起來是真、其實不是 true」的值一樣不算出現了
  for (const appeared of [{}, [], 'false', 'yes', 1]) {
    const v = launch.launchProgressView({ status: 'taken' }, appeared, '小格', 'opus')
    assert.deepEqual(v, { phase: 'opening', text: '那台設備正在啟動…' }, `appeared=${JSON.stringify(appeared)}`)
  }
})

test('正常用法不變：appeared 是 true 才算開好；false 照那一筆的狀態講', () => {
  assert.deepEqual(launch.launchProgressView(null, true, '小格'), { phase: 'done', text: '「小格」已經開好了，可以直接對話。' })
  assert.deepEqual(launch.launchProgressView(null, false), { phase: 'sending', text: '正在發送指令…' })
  // 真的呼叫端傳的是 appearedIn 的回傳值，型別一定是布林
  assert.equal(typeof launch.appearedIn([], 'H', '小格'), 'boolean')
})
