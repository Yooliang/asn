import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createViewingRefill, viewingRefillPlan } from '../../ui/lib/core/foreground-refill.mjs'
import { wakeOnForeground } from '../../ui/lib/core/paced-query.mjs'

const harness = (over = {}) => {
  const calls = []
  const state = { active: 'n1/demo', covered: false, narrow: true, t: 0, ...over }
  const refill = createViewingRefill({
    active: () => state.active, covered: () => state.covered, narrow: () => state.narrow, now: () => state.t,
    markRead: id => calls.push(['markRead', id]),
    syncHistory: id => calls.push(['syncHistory', id]),
    syncReads: () => calls.push(['syncReads']),
    readRoom: plan => calls.push(['readRoom', plan.id]),
    pushLog: id => calls.push(['pushLog', id]),
    noticeId: '@notice-id',
  })
  return { calls, state, refill }
}

test('#3186 m3 回前景補正在看那段：夥伴、群組、通知各走對的補法', async () => {
  assert.deepEqual(viewingRefillPlan({ active: 'n1/demo' }), { kind: 'chat', id: 'n1/demo' })
  assert.deepEqual(viewingRefillPlan({ active: 'room:g1' }), { kind: 'room', id: 'room:g1' })
  assert.deepEqual(viewingRefillPlan({ active: '@notice' }), { kind: 'notice', id: '@notice' })
  const room = harness({ active: 'room:g1' })
  await room.refill.wake()
  assert.deepEqual(room.calls, [['readRoom', 'room:g1']])
  const notice = harness({ active: '@notice' })
  await notice.refill.wake()
  assert.deepEqual(notice.calls, [['markRead', '@notice-id'], ['pushLog', '@notice-id']])
})

test('#3186 m3 被名單蓋住、沒開對話、停在設定分頁時不補', async () => {
  assert.equal(viewingRefillPlan({ active: 'n1/demo', covered: true }), null)
  assert.equal(viewingRefillPlan({ active: '' }), null)
  assert.equal(viewingRefillPlan({ active: '@setting' }), null)
  assert.equal(viewingRefillPlan(), null)
  const covered = harness({ covered: true })
  await covered.refill.wake()
  assert.deepEqual(covered.calls, [])
})

test('#7693 寬版回前景只補正在看的對話：不標已讀、不問已讀同步，群組與通知照舊不補', async () => {
  const wide = harness({ narrow: false })
  await wide.refill.wake()
  assert.deepEqual(wide.calls, [['syncHistory', 'n1/demo']])
  wide.state.t += 5_000
  await wide.refill.wake()
  assert.deepEqual(wide.calls, [['syncHistory', 'n1/demo']])
  for (const over of [{ active: 'room:g1' }, { active: '@notice' }, { active: '@setting' }, { active: '' }, { covered: true }]) {
    assert.equal(viewingRefillPlan({ active: 'n1/demo', narrow: false, ...over }), null, JSON.stringify(over))
  }
  const narrow = harness()
  await narrow.refill.wake()
  assert.deepEqual(narrow.calls, [['markRead', 'n1/demo'], ['syncHistory', 'n1/demo'], ['syncReads']])
})

test('#3186 m3 回前景與取得焦點接連來只補一次，隔夠久再來才補第二次，進背景不補', async () => {
  const { calls, state, refill } = harness()
  const subs = { focus: [], visibility: [] }
  let visible = true
  const screen = {
    visible: () => visible,
    onFocus: fn => subs.focus.push(fn),
    onVisibility: fn => subs.visibility.push(fn),
  }
  wakeOnForeground(screen, [refill])
  subs.visibility[0]()
  subs.focus[0]()
  await new Promise(r => setImmediate(r))
  assert.equal(calls.filter(c => c[0] === 'syncHistory').length, 1)
  state.t += 31_000
  subs.focus[0]()
  await new Promise(r => setImmediate(r))
  assert.equal(calls.filter(c => c[0] === 'syncHistory').length, 2)
  state.t += 31_000
  visible = false
  subs.visibility[0]()
  await new Promise(r => setImmediate(r))
  assert.equal(calls.filter(c => c[0] === 'syncHistory').length, 2)
})

test('#3186 m3 20 秒內第二次回前景：標已讀照做，補往來與已讀同步不重打', async () => {
  const { calls, state, refill } = harness()
  await refill.wake()
  state.t += 20_000
  await refill.wake()
  assert.equal(calls.filter(c => c[0] === 'markRead').length, 2)
  assert.equal(calls.filter(c => c[0] === 'syncHistory').length, 1)
  assert.equal(calls.filter(c => c[0] === 'syncReads').length, 1)
  const notice = harness({ active: '@notice' })
  await notice.refill.wake()
  notice.state.t += 20_000
  await notice.refill.wake()
  assert.equal(notice.calls.filter(c => c[0] === 'markRead').length, 2)
})

test('#3186 m3 清單頁接線：蓋住與窄版判斷、回前景、群組讀取都在', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /active: \(\) => ui\.active, covered: coveredByList, narrow: \(\) => narrowNow\(\)\.narrow/)
  assert.match(src, /wakeOnForeground\(pageScreen, \[refillViewing\]\)/)
  assert.match(src, /hub\.read\(roomIdOf\(plan\.id\)\)/)
})
