import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { useNarrowSettings } from '../../ui/lib/roster/narrow-settings-view.mjs'
import { build, fakeHistory } from '../helpers/narrow-fourth-rig.mjs'
import { mountComponent } from '../helpers/render.mjs'

for (const sync of [true, false]) {
  const mode = sync ? '同步' : '排隊'

  function addPage() {
    const t = build({ sync })
    const h = t.history, pushed = h.pushState, pop = h.onpop
    const add = { page: '', busy: false, set(v) { add.page = v; t.ctl.holdStep(Boolean(v)) } }
    t.ctl.useStepBack(() => { if (!add.page) return false; if (add.busy) return 'busy'; add.set(''); return true })
    h.onpop = s => {
      h.pushState = () => assert.fail('返回途中補的記錄，iPhone 的返回會跳過')
      try { pop(s) } finally { h.pushState = pushed }
    }
    const settle = async () => { for (let i = 0; i < 3; i++) { h.flush(); await new Promise(r => setImmediate(r)) } }
    const back = async (n = 1) => { h.go(-n); await settle() }
    t.ctl.open({ kind: 'acct', node: '' })
    return { ...t, h, add, settle, back, at: h.index, look: () => [add.page, t.st.viewing, h.index - 1] }
  }

  test(`#7675 加設備那一頁自己佔一筆：每次返回都到設備頁，返回途中不補瀏覽記錄（${mode}）`, async () => {
    const t = addPage()
    for (const page of ['pc', 'agent', 'pc']) {
      t.add.set(page)
      assert.deepEqual(t.look(), [page, true, t.at])
      await t.back()
      assert.deepEqual(t.look(), ['', true, t.at - 1])
    }
    t.add.set('agent')
    t.add.set('')
    await t.settle()
    assert.deepEqual(t.look(), ['', true, t.at - 1], '自己取消也把那一筆收掉')
    await t.back()
    assert.deepEqual(t.look(), ['', false, t.at - 2])
  })

  test(`#7675 畫面上的返回跟系統返回一樣；連按兩次回到設定首頁（${mode}）`, async () => {
    const t = addPage()
    t.add.set('pc')
    assert.equal(t.ctl.back(), true)
    await t.settle()
    assert.deepEqual(t.look(), ['', true, t.at - 1])
    t.add.set('pc')
    t.h.go(-1)
    t.h.go(-1)
    await t.settle()
    assert.deepEqual([...t.look(), t.st.fourth], ['', false, t.at - 2, null])
  })

  test(`#7675 長按返回一次跳兩格：到設定首頁，不會再多退（${mode}）`, async () => {
    const t = addPage()
    t.add.set('pc')
    await t.back(2)
    assert.deepEqual([...t.look(), t.ctl.held()], ['', false, t.at - 2, 0])
    t.ctl.open({ kind: 'acct', node: '' })
    await t.back()
    assert.deepEqual(t.look(), ['', false, t.at - 2])
  })

  test(`#7675 正在送出時返回留在原頁，不補瀏覽記錄；送完再返回到設備頁（${mode}）`, async () => {
    const t = addPage()
    t.add.set('code')
    t.add.busy = true
    for (const n of [1, 2]) {
      await t.back(n)
      assert.deepEqual(t.look(), ['code', true, t.at])
    }
    t.add.busy = false
    await t.back()
    assert.deepEqual(t.look(), ['', true, t.at - 1])
  })

  test(`#7675 取消後馬上再開一頁：那一頁照樣有自己的一筆（${mode}）`, async () => {
    const t = addPage()
    t.add.set('pc')
    t.add.set('')
    t.add.set('agent')
    await t.settle()
    assert.deepEqual(t.look(), ['agent', true, t.at])
    await t.back()
    assert.deepEqual(t.look(), ['', true, t.at - 1])
  })

  test(`#7675 開著加設備時離開再回來、往前一頁再返回，層數都對（${mode}）`, async () => {
    const t = addPage()
    t.add.set('pc')
    t.ctl.leave()
    await t.settle()
    assert.deepEqual([...t.look(), t.ctl.held()], ['pc', false, t.at - 2, 0])
    t.ctl.resume()
    assert.deepEqual(t.look(), ['pc', true, t.at])
    await t.back()
    assert.deepEqual(t.look(), ['', true, t.at - 1])
    t.add.set('pc')
    t.ctl.leave()
    await t.settle()
    t.h.go(1)
    await t.settle()
    t.add.set('')
    await t.back()
    assert.deepEqual([...t.look(), t.ctl.held()], ['', false, t.at - 2, 0], '往前一頁再返回，仍退得出去')
  })
}

for (const sync of [true, false]) {
  test(`#7675 密碼還沒存好時返回先問：留下就還在那一頁，離開就到設備頁（${sync ? '同步' : '排隊'}）`, async () => {
    const h = fakeHistory({ sync }), st = narrowFourthState()
    let secret = true, answer = null, page = ''
    const ctl = createNarrowFourth({ history: h, st, isNarrow: () => true, column: () => 'list', showList: () => {}, guard: { needs: () => secret, ask: run => { answer = run } } })
    const set = v => { page = v; ctl.holdStep(Boolean(v)) }
    ctl.useStepBack(() => { if (!page) return false; secret = false; set(''); return true })
    h.onpop = s => ctl.onPop(s)
    const back = async (go = () => h.back()) => { go(); h.flush(); await new Promise(r => setImmediate(r)); h.flush() }
    secret = false
    ctl.open({ kind: 'acct', node: '' })
    set('agent')
    secret = true
    await back()
    assert.deepEqual([typeof answer, page, st.viewing, h.index, ctl.held()], ['function', 'agent', true, 2, 2], '留下')
    await back(answer)
    assert.deepEqual([page, st.viewing, h.index, ctl.held()], ['', true, 1, 1], '離開')
    await back()
    assert.deepEqual([st.viewing, h.index], [false, 0])
  })
}

test('#7675 沒在看內頁時不動瀏覽記錄；寬版收掉內頁後也不留下那一筆', () => {
  const t = build()
  t.ctl.holdStep(true)
  t.ctl.holdStep(false)
  assert.equal(t.history.size, 1)
  t.ctl.open({ kind: 'acct', node: '' })
  t.ctl.holdStep(true)
  t.ctl.release()
  assert.equal(t.ctl.held(), 0)
  t.ctl.holdStep(false)
  assert.equal(t.history.index, 2, '收掉內頁由寬版自己處理記錄')
})

test('#7675 加設備的每一頁都佔一筆瀏覽記錄：設備頁、帳號頁進來都退回原處，跳到詳情再退不會亂', async () => {
  const entries = [null]
  let at = 0, fourth, setSt, st, flow
  const history = {
    pushState(state) { entries.splice(++at); entries.push(state) },
    replaceState(state) { entries[at] = state },
    go(n) { if (entries[at + n] === undefined) return; at += n; fourth.onPop(entries[at]) },
  }
  const host = mountComponent({ props: ['run'], setup: p => { p.run(); return () => null } }, { run: () => {
    const Vue = globalThis.Vue
    setSt = Vue.reactive({ acctTab: 'devices' })
    st = Vue.reactive(narrowFourthState())
    fourth = createNarrowFourth({ history, st, isNarrow: () => true, column: () => 'list', showList: () => {} })
    flow = createAddDevice({ api: {}, reactive: Vue.reactive, status: async () => ({ signed_in: true }), copy: async () => {}, read: async () => '' })
    useNarrowSettings({ fourth, st, setSt, summary: () => '', apply: () => {}, wakeDevices: () => {}, updateWaiting: () => false, addFlow: flow })
  } })
  const look = () => [flow.state.page, setSt.acctTab, st.fourth?.page.node ?? null, at]
  try {
    fourth.open({ kind: 'acct', node: '' })
    for (const page of ['pc', 'agent', 'host']) {
      flow.start(page)
      assert.deepEqual(look(), [page, 'devices', '', 2])
      history.go(-1)
      assert.deepEqual(look(), ['', 'devices', '', 1])
    }
    setSt.acctTab = 'devices'
    flow.start('agent', { vendor: 'claude' })
    flow.toCode()
    assert.deepEqual(look(), ['code', 'devices', '', 2], '同一次加設備裡換頁不多佔一筆')
    history.go(-1)
    assert.deepEqual(look(), ['', 'accounts', '', 1])
    setSt.acctTab = 'devices'
    flow.start('pc')
    setSt.acctTab = 'accounts'
    assert.equal(at, 1, '換到帳號分頁就收掉那一筆')
    setSt.acctTab = 'devices'
    assert.equal(at, 2)
    fourth.pushLayer({ kind: 'acct', node: 'M1' })
    assert.deepEqual(look(), ['pc', 'devices', 'M1', 2], '跳到某一台的詳情')
    history.go(-1)
    assert.deepEqual(look(), ['pc', 'devices', '', 2])
    history.go(-1)
    assert.deepEqual(look(), ['', 'devices', '', 1])
    history.go(-1)
    assert.deepEqual([st.viewing, at], [false, 0])
  } finally { host.unmount() }
})
