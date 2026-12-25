import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.Vue = { computed: fn => ({ get value() { return fn() } }), ref: v => ({ value: v }), nextTick: fn => Promise.resolve().then(fn) }
const { latestCorrectionStep, useFollowLatest, LATEST_CORRECTION_MAX_FRAMES, LATEST_CORRECTION_MAX_MS } = await import('../../ui/lib/chat/follow-latest.mjs')

const sample = over => ({ pinned: true, now: 0, height: 1000, top: 0, targetTop: 1000, ...over })

test('#4587 校正決策：高度還在變就繼續校正，連續穩定才停', () => {
  let d = latestCorrectionStep(null, sample())
  assert.equal(d.done, false)
  assert.equal(d.top, 1000)
  d.state.expectedTop = 700
  d = latestCorrectionStep(d.state, sample({ now: 16, height: 1400, top: 700, targetTop: 1400 }))
  assert.equal(d.done, false, '高度變大（列實際排版後變高）不能停在舊的最底')
  assert.equal(d.top, 1400)
  d.state.expectedTop = 1100
  for (let i = 1; i <= 3; i++) {
    d = latestCorrectionStep(d.state, sample({ now: 16 + i * 16, height: 1400, top: 1100, targetTop: 1400 }))
    d.state.expectedTop = 1100
  }
  assert.equal(d.done, true)
  assert.equal(d.reason, 'stable')
})

test('#4587 校正決策：使用者往上捲就停，不把人拉回最底', () => {
  let d = latestCorrectionStep(null, sample())
  d.state.expectedTop = 700
  d = latestCorrectionStep(d.state, sample({ now: 16, top: 650 }))
  assert.equal(d.done, true)
  assert.equal(d.reason, 'user-scroll')
  assert.equal(d.top, null, '停的時候不准再設 scrollTop')
  const unpinned = latestCorrectionStep(null, sample({ pinned: false }))
  assert.equal(unpinned.done, true)
  assert.equal(unpinned.reason, 'unpinned')
  assert.equal(unpinned.top, null)
})

test('#4587 校正決策：高度一直變也有界，幀數與時間先到先停', () => {
  let state = null, frames = 0, d
  do {
    frames++
    d = latestCorrectionStep(state, sample({ now: frames * 16, height: 1000 + frames * 100, top: state?.expectedTop ?? 0, targetTop: 1000 + frames * 100 }))
    state = d.state
    state.expectedTop = 700 + frames * 100
  } while (!d.done && frames < 1000)
  assert.equal(d.reason, 'bound')
  assert.equal(frames, LATEST_CORRECTION_MAX_FRAMES, '不無限迴圈：幀數上限到了就停')
  const slow = latestCorrectionStep({ frames: 1, stable: 0, height: 1000, expectedTop: 700, startedAt: 0 }, sample({ now: LATEST_CORRECTION_MAX_MS, height: 2000, top: 700, targetTop: 2000 }))
  assert.equal(slow.done, true)
  assert.equal(slow.reason, 'bound')
  assert.equal(slow.top, 2000, '停之前最後校正一次到當下的最底')
})

function fakePane() {
  const queue = []
  globalThis.requestAnimationFrame = fn => { queue.push(fn); return queue.length }
  let height = 1000, top = 0
  const el = {
    clientHeight: 300,
    querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 0 }),
    get scrollHeight() { return height },
    get scrollTop() { return top },
    set scrollTop(v) { top = Math.max(0, Math.min(v, height - 300)) },
  }
  const follow = useFollowLatest({ value: el })
  let now = 0
  const frames = (n, grow = 0) => {
    for (let i = 0; i < n && queue.length; i++) {
      height += grow
      now += 16
      queue.shift()(now)
    }
  }
  return { el, follow, queue, frames, grow: v => { height += v }, top: () => top, setTop: v => { top = v } }
}

test('#4587 goLatest：第一次設定後高度又變大，rAF 校正把位置拉回真的最底，穩定後自己停', async () => {
  const p = fakePane()
  await p.follow.goLatest()
  assert.equal(p.top(), 700, 'nextTick 先照舊設一次')
  p.grow(400)
  p.frames(10)
  assert.equal(p.top(), 1100, '列排版後 scrollHeight 變大，校正後停在新的最底')
  assert.equal(p.queue.length, 0, '穩定後不再排下一幀')
})

test('#4587 goLatest：校正途中使用者往上捲，迴圈停下、不再拉回最底', async () => {
  const p = fakePane()
  await p.follow.goLatest()
  p.grow(400)
  p.setTop(500)
  p.follow.noteScroll()
  p.frames(10)
  assert.equal(p.top(), 500)
  assert.equal(p.queue.length, 0)
  const q = fakePane()
  await q.follow.goLatest()
  q.grow(400)
  q.setTop(690)
  q.frames(10)
  assert.equal(q.top(), 690, '還沒收到捲動事件、位置已被往上移，也停')
  assert.equal(q.queue.length, 0)
})

test('#4587 goLatest：高度每幀都變大，校正有界停下，不無限排幀', async () => {
  const p = fakePane()
  await p.follow.goLatest()
  p.frames(200, 50)
  assert.equal(p.queue.length, 0, '達幀數上限就停，不無限迴圈')
})
