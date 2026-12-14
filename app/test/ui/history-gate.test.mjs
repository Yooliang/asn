// 瀏覽記錄的「退完才做下一步」等待閘（#3181 4a）：lib/core/history-gate.mjs。
// 手機的分頁導覽原本自己帶一份，抽出來讓電腦窄版的返回（4b）共用；這支鎖住三件事：
// ① 時序：退記錄是非同步的，要等 popstate 回來（take＋settle）才算退完，等的人在那之前一個都不放行；
// ② 手機導覽走的是這一份，不再自己另帶一份；③ 手機行為不變（既有手機導覽測試原樣全過，另在這裡用真的 createMobileNav 走一遍等待的時序）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHistoryGate } from '../../ui/lib/core/history-gate.mjs'
import { createMobileNav } from '../../ui/lib/mobile/mobile-nav.mjs'
import { initialNav, tabNav } from '../../ui/lib/mobile/mobile.mjs'

// 假的瀏覽記錄：back／go 只記下要退幾筆，不會自己回 popstate（真的瀏覽器是非同步的）
function fakeHistory() {
  const calls = []
  return { calls, back: () => calls.push(['back']), go: d => calls.push(['go', d]) }
}

test('沒有事在等：不忙、whenSettled 馬上完成、take 回 null', async () => {
  const gate = createHistoryGate(fakeHistory())
  assert.equal(gate.busy(), false)
  assert.equal(gate.pending(), null)
  assert.equal(gate.take(), null)
  await gate.whenSettled()
})

test('back／go：記下要等的事並退記錄，退完（take）之前一直忙', () => {
  const h = fakeHistory()
  const gate = createHistoryGate(h)
  const then = { tab: 'chats' }
  gate.back(then)
  assert.deepEqual(h.calls, [['back']])
  assert.equal(gate.busy(), true)
  assert.equal(gate.pending(), then, '回的就是記下的那一件事')
  assert.equal(gate.take(), then)
  assert.equal(gate.busy(), false)
  gate.go({ close: true }, -3)
  assert.deepEqual(h.calls, [['back'], ['go', -3]])
  assert.equal(gate.busy(), true)
})

test('wait：只記下要等的事，不碰瀏覽記錄（抽屜自己會收）', () => {
  const h = fakeHistory()
  const gate = createHistoryGate(h)
  gate.wait({ goTab: 'me' })
  assert.deepEqual(h.calls, [])
  assert.equal(gate.busy(), true)
})

test('先記再退：歷史同步回 popstate 時，等的事已經在閘裡可以取', () => {
  let taken = 'unset'
  const gate = createHistoryGate({ back: () => { taken = gate.take() }, go: () => {} })
  gate.back({ tab: 'chats' })
  assert.deepEqual(taken, { tab: 'chats' }, '退記錄的當下閘裡就要有東西，晚記就收不到')
  assert.equal(gate.busy(), false)
})

test('whenSettled：等 popstate 才放行，沒退完（還在等）不放行', async () => {
  const gate = createHistoryGate(fakeHistory())
  gate.back({ tab: 'chats' })
  const seen = []
  const w = gate.whenSettled().then(() => seen.push('released'))
  await Promise.resolve()
  assert.deepEqual(seen, [], '還沒收到 popstate，不能放行')
  gate.settle()
  await Promise.resolve()
  assert.deepEqual(seen, [], '收到 popstate 但事還在等（退到的不是要的那一筆、要再退一次）：settle 也不放行')
  gate.take()
  gate.settle()
  await w
  assert.deepEqual(seen, ['released'])
})

test('所有等的人一起放行一次；放行之後才來等的人不會被重複叫', async () => {
  const gate = createHistoryGate(fakeHistory())
  gate.back({ tab: 'me' })
  const order = []
  const a = gate.whenSettled().then(() => order.push('a'))
  const b = gate.whenSettled().then(() => order.push('b'))
  gate.take(); gate.settle()
  await Promise.all([a, b])
  assert.deepEqual(order, ['a', 'b'])
  gate.settle()
  await gate.whenSettled()
  assert.deepEqual(order, ['a', 'b'], '再 settle 一次也不會重複叫')
})

test('手機導覽走的是這一份等待閘，不再自己帶一份', () => {
  const src = fs.readFileSync(new URL('../../ui/lib/mobile/mobile-nav.mjs', import.meta.url), 'utf8')
  assert.match(src, /import \{ createHistoryGate \} from '\.\.\/core\/history-gate\.mjs'/)
  assert.doesNotMatch(src, /\blet pending\b|\blet waiters\b|\bnew Promise\(/, '手機導覽又自己帶了一份「等 popstate」的機制')
})

test('真的 createMobileNav 走一遍：從「設定」點夥伴要退回對話分頁，whenSettled 等 popstate 回來才放行', async () => {
  const entries = [{ state: initialNav() }]
  let idx = 0
  const queue = []
  const history = {
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = { state: structuredClone(s) } },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
    get state() { return entries[idx].state },
  }
  const nav = { ...initialNav() }
  const st = { fourth: null }
  const r = createMobileNav({ history, nav, st })
  r.go(tabNav('me'))
  assert.equal(nav.tab, 'me')
  assert.equal(r.openChat(), true)
  assert.equal(r.busy(), true, '退記錄已送出、還沒收到 popstate：導覽忙')
  assert.equal(r.openChat(), false, '忙的時候不能再開一次')
  let settled = false
  const w = r.whenSettled().then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false, '還沒收到 popstate，不能放行')
  const d = queue.shift()
  idx = Math.max(0, Math.min(entries.length - 1, idx + d))
  r.onPop(structuredClone(entries[idx].state))
  await w
  assert.equal(settled, true)
  assert.equal(r.busy(), false)
  assert.equal(nav.tab, 'chats')
})
