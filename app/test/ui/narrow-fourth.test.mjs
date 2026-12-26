import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NARROW_PAGE, createNarrowFourth, narrowFourthLabel, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { FOURTH_KEEP_MS, guidePage } from '../../ui/lib/mobile/mobile-fourth.mjs'

const SETTING_ME = { kind: 'setting', cat: 'me' }
const GUIDE_START = guidePage('start')

function fakeHistory({ sync }) {
  const entries = [{ state: null }]
  let index = 0
  let escaped = 0
  const queue = []
  const h = {
    get state() { return entries[index].state },
    get index() { return index },
    get size() { return entries.length },
    get escaped() { return escaped },
    onpop: () => {},
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go(d) {
      const land = () => {
        const to = index + d
        if (to < 0) { escaped++; return }
        if (to >= entries.length) return
        index = to
        h.onpop(entries[index].state)
      }
      if (sync) land(); else queue.push(land)
    },
    back() { h.go(-1) },
    forward() { h.go(1) },
    flush() { while (queue.length) queue.shift()() },
  }
  return h
}

function build({ sync = true, narrow = true, column = 'list' } = {}) {
  const st = narrowFourthState()
  const env = { narrow, column, clock: 1_000_000 }
  const history = fakeHistory({ sync })
  const ctl = createNarrowFourth({
    history, st, isNarrow: () => env.narrow, column: () => (env.narrow ? env.column : ''),
    showList: () => { env.column = 'list' }, now: () => env.clock,
  })
  history.onpop = state => ctl.onPop(state)
  return { st, env, history, ctl, label: () => narrowFourthLabel(st.fourth) }
}

for (const sync of [true, false]) {
  const mode = sync ? '同步' : '排隊'
  const settle = h => { if (!sync) h.flush() }

  test(`#4533 返回先問 stepBack：吃掉就留在原頁，畫面上的返回與系統返回都一樣（${mode}）`, () => {
    const t = build({ sync })
    let eat = true, asked = 0
    t.ctl.useStepBack(() => { asked++; return eat })
    t.ctl.open({ kind: 'acct', node: '' })
    assert.equal(t.ctl.back(), true); settle(t.history)
    assert.deepEqual([asked, t.st.viewing, t.history.index], [1, true, 1])
    t.history.back(); settle(t.history)
    assert.deepEqual([asked, t.st.viewing, t.history.index, t.ctl.held()], [2, true, 1, 1])
    assert.deepEqual(t.history.state, { asnNarrow: 'narrow-page', depth: 1 })
    eat = false
    assert.equal(t.ctl.back(), true); settle(t.history)
    assert.deepEqual([asked, t.st.viewing, t.history.index], [3, false, 0])
  })

  test(`開內頁：每層推一筆記錄、第 4 格換成標題（${mode}）`, () => {
    const t = build({ sync })
    assert.equal(t.label(), null)
    assert.equal(t.ctl.open(SETTING_ME), true)
    assert.equal(t.history.size, 2)
    assert.deepEqual(t.history.state, { asnNarrow: 'narrow-page', depth: 1 })
    assert.equal(NARROW_PAGE, 'narrow-page')
    assert.equal(t.st.viewing, true)
    assert.equal(t.label(), '個人')
    assert.equal(t.ctl.held(), 1)
  })

  test(`兩層的內頁推兩筆，返回一次退一層、退到頭收起（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    assert.equal(t.history.size, 3)
    assert.equal(t.label(), '開始使用 ASN')
    assert.deepEqual(t.history.state, { asnNarrow: 'narrow-page', depth: 2 })
    assert.equal(t.ctl.back(), true); settle(t.history)
    assert.equal(t.st.viewing, true)
    assert.equal(t.label(), '使用指引')
    assert.equal(t.ctl.held(), 1)
    assert.equal(t.ctl.back(), true); settle(t.history)
    assert.equal(t.st.viewing, false)
    assert.equal(t.st.fourth, null)
    assert.equal(t.label(), null)
    assert.equal(t.history.index, 0)
  })

  test(`整個關閉：一次退掉全部記錄（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    assert.equal(t.ctl.close(), true); settle(t.history)
    assert.equal(t.st.fourth, null)
    assert.equal(t.st.viewing, false)
    assert.equal(t.history.index, 0)
  })

  test(`切到別的分頁：先退記錄、退完才做接著的事，內容留著並開始計時，點第 4 格再推回去（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    let ran = 0
    assert.equal(t.ctl.leave({ run: () => { ran++ } }), true)
    assert.equal(ran, sync ? 1 : 0)
    settle(t.history)
    assert.equal(ran, 1)
    assert.equal(t.st.viewing, false)
    assert.equal(t.history.index, 0)
    assert.equal(t.label(), '開始使用 ASN')
    assert.equal(t.st.fourth.leftAt, t.env.clock)
    assert.equal(t.ctl.resume(), true)
    assert.equal(t.history.index, 2)
    assert.equal(t.st.viewing, true)
    assert.equal(t.st.fourth.leftAt, 0)
  })

  test(`已在看一個內頁再開另一個：先退掉舊的、退完才推新的（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    assert.equal(t.ctl.open(SETTING_ME), true)
    settle(t.history)
    assert.equal(t.label(), '個人')
    assert.equal(t.history.index, 1)
    assert.equal(t.st.viewing, true)
  })

  test(`離開後系統前進：內容還留著就照記錄重開（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    t.ctl.leave({}); settle(t.history)
    assert.equal(t.st.viewing, false)
    t.history.forward(); settle(t.history)
    assert.equal(t.st.viewing, true)
    assert.equal(t.label(), '使用指引')
    assert.equal(t.ctl.held(), 1)
  })

  test(`寬版收到返回：held 照記錄退，退到 0 就收起（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(SETTING_ME)
    t.env.narrow = false
    t.history.back(); settle(t.history)
    assert.deepEqual([t.st.viewing, t.st.fourth, t.ctl.held()], [false, null, 0])
  })

  test(`連按：一層內頁連按兩次返回，只退一筆，不會退出內頁底下那一筆（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(SETTING_ME)
    assert.equal(t.ctl.back(), true)
    assert.equal(t.ctl.back(), false)
    settle(t.history)
    assert.equal(t.history.index, 0)
    assert.equal(t.history.escaped, 0)
    assert.equal(t.st.viewing, false)
    assert.equal(t.st.fourth, null)
    assert.equal(t.ctl.busy(), false)
  })

  test(`連按：兩層內頁連按三次返回，最多退兩筆（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    const taps = [t.ctl.back(), t.ctl.back(), t.ctl.back()]
    assert.deepEqual(taps, [true, true, false])
    settle(t.history)
    assert.equal(t.history.index, 0)
    assert.equal(t.history.escaped, 0)
    assert.equal(t.st.viewing, false)
    assert.equal(t.st.fourth, null)
    assert.equal(t.ctl.busy(), false)
  })

  test(`連按：整個關閉連叫兩次，只退一次（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    assert.equal(t.ctl.close(), true)
    assert.equal(t.ctl.close(), false)
    settle(t.history)
    assert.equal(t.history.index, 0)
    assert.equal(t.history.escaped, 0)
    assert.equal(t.st.fourth, null)
  })

  test(`連按：返回後馬上關閉、關閉後馬上返回，都不會多退（${mode}）`, () => {
    const a = build({ sync })
    a.ctl.open(GUIDE_START)
    assert.equal(a.ctl.back(), true)
    assert.equal(a.ctl.close(), sync)
    settle(a.history)
    assert.equal(a.history.escaped, 0)
    assert.ok(a.history.index >= 0)
    const b = build({ sync })
    b.ctl.open(GUIDE_START)
    assert.equal(b.ctl.close(), true)
    assert.equal(b.ctl.back(), false)
    settle(b.history)
    assert.equal(b.history.index, 0)
    assert.equal(b.history.escaped, 0)
  })

  test(`連按：返回後馬上離開、離開後馬上返回，都不會多退（${mode}）`, () => {
    const a = build({ sync })
    a.ctl.open(SETTING_ME)
    let ran = 0
    assert.equal(a.ctl.back(), true)
    assert.equal(a.ctl.leave({ run: () => { ran++ } }), sync)
    settle(a.history)
    assert.equal(a.history.escaped, 0)
    assert.equal(a.history.index, 0)
    assert.equal(ran, sync ? 1 : 0)
    const b = build({ sync })
    b.ctl.open(SETTING_ME)
    assert.equal(b.ctl.leave({}), true)
    assert.equal(b.ctl.back(), false)
    settle(b.history)
    assert.equal(b.history.escaped, 0)
    assert.equal(b.history.index, 0)
  })
}

test('連按：退記錄還沒回來時開內頁、往裡走一層、切回內頁都不動，退完以後恢復', () => {
  const t = build({ sync: false })
  t.ctl.open(GUIDE_START)
  assert.equal(t.ctl.back(), true)
  assert.equal(t.ctl.busy(), true)
  assert.equal(t.ctl.open(SETTING_ME), false)
  assert.equal(t.ctl.pushLayer(GUIDE_START), false)
  assert.equal(t.ctl.resume(), false)
  t.history.flush()
  assert.equal(t.ctl.busy(), false)
  assert.equal(t.st.viewing, true)
  assert.equal(t.ctl.held(), 1)
  assert.equal(t.ctl.open(SETTING_ME), true)
})

test('等退完：退記錄還沒回來時 whenSettled 不完成，popstate 全回來才完成', async () => {
  const t = build({ sync: false })
  t.ctl.open(GUIDE_START)
  t.ctl.back(); t.ctl.back()
  let done = false
  const waiting = t.ctl.whenSettled().then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false)
  t.history.flush()
  await waiting
  assert.equal(done, true)
  assert.equal(t.ctl.busy(), false)
  await t.ctl.whenSettled()
})

test('內頁往裡走一層：推一筆；取代目前這層不多推', () => {
  const t = build()
  t.ctl.open(guidePage(''))
  assert.equal(t.history.size, 2)
  assert.equal(t.ctl.pushLayer(GUIDE_START), true)
  assert.equal(t.history.size, 3)
  assert.equal(t.ctl.held(), 2)
  assert.equal(t.ctl.pushLayer(guidePage('start'), { replace: true }), true)
  assert.equal(t.history.size, 3)
  assert.equal(t.ctl.pushLayer({ kind: 'nope' }), false)
})

test('不該開的時候回 false、也不推記錄', () => {
  const bad = build()
  assert.equal(bad.ctl.open({ kind: 'nope' }), false)
  assert.equal(bad.ctl.open(null), false)
  assert.equal(bad.history.size, 1)
  const wide = build({ narrow: false })
  assert.equal(wide.ctl.open(SETTING_ME), false)
  const inChat = build({ column: 'chat' })
  assert.equal(inChat.ctl.open(SETTING_ME), false)
  assert.equal(inChat.history.size, 1)
  const busy = build({ sync: false })
  busy.ctl.open(SETTING_ME)
  busy.ctl.leave({})
  assert.equal(busy.ctl.busy(), true)
  assert.equal(busy.ctl.open(guidePage('')), false)
  assert.equal(busy.ctl.back(), false)
  assert.equal(busy.ctl.resume(), false)
})

test('離開 3 分鐘沒回來：第 4 格變回通知；正在看時不收', () => {
  const t = build()
  t.ctl.open(SETTING_ME)
  t.env.clock += FOURTH_KEEP_MS * 2
  assert.equal(t.ctl.check(), false)
  t.ctl.leave({})
  assert.equal(FOURTH_KEEP_MS, 180000)
  t.env.clock += FOURTH_KEEP_MS - 1
  assert.equal(t.ctl.check(), false)
  assert.equal(t.label(), '個人')
  t.env.clock += 1
  assert.equal(t.ctl.check(), true)
  assert.equal(t.label(), null)
})

test('有新通知進來：離開內頁就讓回通知，正在看時不搶', () => {
  const t = build()
  t.ctl.open(SETTING_ME)
  assert.equal(t.ctl.noticeArrived(), false)
  assert.equal(t.label(), '個人')
  t.ctl.leave({})
  assert.equal(t.ctl.noticeArrived(), true)
  assert.equal(t.label(), null)
  assert.equal(t.ctl.holds(), false)
})

test('第 4 格的字：進階設定的某一家維持上一層的名字，其餘寫標題', () => {
  assert.equal(narrowFourthLabel(null), null)
  assert.equal(narrowFourthLabel({ page: { kind: 'setting', cat: 'advanced:claude' } }), '進階設定')
  assert.equal(narrowFourthLabel({ page: SETTING_ME }), '個人')
  assert.equal(narrowFourthLabel({ page: { kind: 'setting', cat: 'notify' } }), '提醒與聲音')
  assert.equal(narrowFourthLabel({ page: guidePage('') }), '使用指引')
})

test('離開時沒在看內頁：不碰記錄、直接做接著的事', () => {
  const t = build()
  let ran = 0
  assert.equal(t.ctl.leave({ run: () => { ran++ } }), true)
  assert.equal(ran, 1)
  assert.equal(t.history.size, 1)
})

for (const sync of [true, false]) {
  const mode = sync ? '同步' : '排隊'
  const settle = h => { if (!sync) h.flush() }

  test(`#3183 從內頁進對話再返回名單：回到剛才的內頁，不是設定首頁（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(SETTING_ME)
    settle(t.history)
    t.ctl.pushLayer({ kind: 'acct', node: 'n1' })
    settle(t.history)
    const page = t.st.fourth.page
    assert.equal(t.st.viewing, true)
    assert.equal(t.ctl.leave({ run: () => { t.env.column = 'chat' }, returning: true }), true)
    settle(t.history)
    assert.equal(t.st.viewing, false)
    assert.equal(t.env.column, 'chat')
    t.env.column = 'list'
    assert.equal(t.ctl.comeBack(), true)
    settle(t.history)
    assert.equal(t.st.viewing, true)
    assert.deepEqual(t.st.fourth.page, page)
    assert.equal(t.ctl.comeBack(), false, '只回一次')
  })

  test(`#3183 一般離開內頁不會自己回來；忘記之後也不回（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(SETTING_ME)
    settle(t.history)
    t.ctl.leave({ run: () => { t.env.column = 'chat' } })
    settle(t.history)
    t.env.column = 'list'
    assert.equal(t.ctl.comeBack(), false)
    assert.equal(t.st.viewing, false)
    t.ctl.open(SETTING_ME)
    settle(t.history)
    t.ctl.leave({ run: () => { t.env.column = 'chat' }, returning: true })
    settle(t.history)
    t.ctl.forget()
    t.env.column = 'list'
    assert.equal(t.ctl.comeBack(), false)
    assert.equal(t.st.viewing, false)
  })
}

test('#3183 進對話後直接點第 4 格接回內頁，記著的旗標清掉，不會之後又接回一次', () => {
  const t = build({ sync: true })
  t.ctl.open(SETTING_ME)
  t.ctl.leave({ run: () => { t.env.column = 'chat' }, returning: true })
  t.env.column = 'list'
  assert.equal(t.ctl.resume(), true)
  assert.equal(t.st.viewing, true)
  t.ctl.leave({ run: () => {} })
  assert.equal(t.ctl.comeBack(), false)
  assert.equal(t.st.viewing, false)
})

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
