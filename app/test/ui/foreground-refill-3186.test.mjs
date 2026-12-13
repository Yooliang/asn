import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { viewingRefillPlan } from '../../ui/lib/core/foreground-refill.mjs'
import { wakeOnForeground } from '../../ui/lib/core/paced-query.mjs'

test('#3186 m3 回前景補正在看那段：夥伴、群組、通知各走對的補法', () => {
  assert.deepEqual(viewingRefillPlan({ active: 'n1/demo' }), { kind: 'chat', id: 'n1/demo' })
  assert.deepEqual(viewingRefillPlan({ active: 'room:g1' }), { kind: 'room', id: 'room:g1' })
  assert.deepEqual(viewingRefillPlan({ active: '@notice' }), { kind: 'notice', id: '@notice' })
})

test('#3186 m3 被名單蓋住、沒開對話、停在設定分頁時不補', () => {
  assert.equal(viewingRefillPlan({ active: 'n1/demo', covered: true }), null)
  assert.equal(viewingRefillPlan({ active: '' }), null)
  assert.equal(viewingRefillPlan({ active: '@setting' }), null)
  assert.equal(viewingRefillPlan(), null)
})

test('#3186 m3 回前景與取得焦點都叫補往來，進背景不叫', () => {
  const subs = { focus: [], visibility: [] }
  let visible = true, calls = 0
  const screen = {
    visible: () => visible,
    onFocus: fn => subs.focus.push(fn),
    onVisibility: fn => subs.visibility.push(fn),
  }
  wakeOnForeground(screen, [{ wake: () => { calls++ } }])
  subs.visibility[0]()
  subs.focus[0]()
  visible = false
  subs.visibility[0]()
  assert.equal(calls, 2)
})

test('#3186 m3 清單頁接線：回前景補往來、已讀與已讀同步都在', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /wakeOnForeground\(pageScreen, \[\{ wake: refillViewing \}\]\)/)
  assert.match(src, /core\.markRead\(plan\.id\); void core\.syncHistory\(plan\.id\); void core\.syncReads\(\)/)
  assert.match(src, /hub\.read\(roomIdOf\(plan\.id\)\)/)
})
