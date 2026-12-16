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
