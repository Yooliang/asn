import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NARROW_CHAT } from '../../ui/lib/roster/narrow-back.mjs'
import { reactive, rig, settle } from '../helpers/narrow-sheet-rig.mjs'

const { bindNarrowGroupBack } = await import('../../ui/pages/list/narrow-claim-back.mjs')

function world(o) {
  const t = rig(o)
  const flow = { state: reactive({ view: '' }), close() { flow.state.view = '' } }
  const bind = () => bindNarrowGroupBack({ flow, sheetNav: t.sheetNav })
  const closeLastChat = async () => { t.env.column = 'list'; t.env.hasChat = false; t.back.syncTab(); await settle(); t.flush(); await settle() }
  return { ...t, flow, bind, closeLastChat }
}
const run = (name, o, fn) => test(name, async () => { const t = world(o); try { await fn(t) } finally { t.end() } })

run('#8451 手機網頁重開回到上次的對話：按返回先回名單，不會直接離開', { column: 'chat' }, async t => {
  assert.equal(t.depth(), 0, '剛重開，沒有可以退的')
  t.back.catchUp()
  assert.deepEqual([t.depth(), history.state], [1, { asnNarrow: NARROW_CHAT }])
  t.back.catchUp()
  assert.equal(t.depth(), 1, '補過就不再補')
  t.press()
  assert.deepEqual([t.depth(), t.env.column], [0, 'list'])
})

run('#8451 重開停在名單、或是寬畫面：不多補一筆', { column: 'list' }, async t => {
  t.back.catchUp()
  Object.assign(t.env, { narrow: false, column: 'chat' })
  t.back.catchUp()
  assert.equal(t.depth(), 0)
})

run('#8451 重開時框已經開著：先關框，再按一次回名單', { column: 'chat' }, async t => {
  t.flow.state.view = 'join'
  t.bind()
  await settle()
  t.back.catchUp()
  assert.deepEqual([t.depth(), t.nav.sheet], [1, 'group'])
  t.press()
  await settle()
  assert.deepEqual([t.flow.state.view, t.env.column, t.depth(), history.state], ['', 'chat', 1, { asnNarrow: NARROW_CHAT }])
  t.press()
  assert.deepEqual([t.env.column, t.depth()], ['list', 0])
})

run('#8451 從邀請連結打開、框比畫面先開好：按返回只關框，不會離開網站', { column: 'list' }, async t => {
  t.flow.state.view = 'join'
  t.bind()
  await settle()
  assert.deepEqual([t.depth(), t.nav.sheet], [1, 'group'])
  t.press()
  await settle()
  assert.deepEqual([t.flow.state.view, t.depth()], ['', 0])
})

run('#8451 退出群組、最後一個對話也關了：那一筆收掉，回名單後不用多按一次', { column: 'list' }, async t => {
  t.bind()
  t.back.enter()
  t.back.syncTab()
  t.flow.state.view = 'manage'
  await settle()
  assert.equal(t.depth(), 2)
  await t.closeLastChat()
  assert.equal(t.depth(), 2, '框還開著先不動')
  t.flow.state.view = ''
  await settle()
  t.flush()
  await settle()
  t.flush()
  assert.deepEqual([t.depth(), t.env.column, t.back.pushed()], [0, 'list', false])
})

run('#8451 沒開框，直接關掉最後一個對話也一樣；還有別的對話就照舊', { column: 'list' }, async t => {
  t.back.enter()
  t.back.syncTab()
  t.env.column = 'list'
  t.back.syncTab()
  assert.deepEqual([t.pending(), t.depth()], [0, 1], '還有別的對話')
  await t.closeLastChat()
  assert.deepEqual([t.depth(), t.back.pushed()], [0, false])
  t.env.hasChat = true
  t.back.enter()
  assert.deepEqual([t.depth(), t.env.column], [1, 'chat'], '再打開一個照樣有得退')
})

run('#8451 在對話裡重新整理：對話還沒放回來之前，不把那一筆退掉', { column: 'chat' }, async t => {
  t.back.catchUp()
  t.env.column = 'list'
  t.env.hasChat = false
  t.back.syncTab()
  assert.equal(t.pending(), 0)
})

run('#8451 對話放回來時剛好在退別的記錄：先不疊新的，退完停在名單，記錄也在底層', { column: 'list' }, async t => {
  let top = 'settings'
  t.back.useTabs({ top: () => top, goHome() {}, others: { busy: () => false } })
  t.back.syncTab()
  top = 'partners'
  t.back.syncTab()
  assert.deepEqual([t.depth(), t.pending()], [1, 1], '設定頁那一筆正在退')
  t.env.column = 'chat'
  t.back.catchUp()
  assert.equal(t.depth(), 1)
  t.flush()
  assert.deepEqual([t.depth(), t.env.column, t.back.pushed()], [0, 'list', false])
})
