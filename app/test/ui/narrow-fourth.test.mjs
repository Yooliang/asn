// 電腦窄版的「借第 4 格」內頁接縫（#3181 階段 3 的接縫，lib/roster/narrow-fourth.mjs）：
// 內頁的每一層在瀏覽記錄上各占一筆、返回一次退一層、切到別的分頁先退記錄再切、內容留著 3 分鐘、有新通知第 4 格讓回通知。
// 用假的瀏覽記錄（同步回 popstate 與排隊回兩種），頁面描述、層數、標題、計時全部走手機現有的 lib/mobile/mobile-fourth.mjs（不另抄）。
// 真的瀏覽器的 history.back／go 與畫面由冒煙探測驗（test/smoke/probes/narrowFourth.mjs）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NARROW_PAGE, createNarrowFourth, narrowFourthLabel, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { FOURTH_KEEP_MS, guidePage } from '../../ui/lib/mobile/mobile-fourth.mjs'

const SETTING_ME = { kind: 'setting', cat: 'me' }
const GUIDE_START = guidePage('start')   // 指引單篇：下面還有篇目列表，所以是兩層

/** 假的瀏覽記錄：pushState 丟掉前進的記錄；go／back 可以同步或排隊回 popstate */
function fakeHistory({ sync }) {
  const entries = [{ state: null }]
  let index = 0
  const queue = []
  const h = {
    get state() { return entries[index].state },
    get index() { return index },
    get size() { return entries.length },
    onpop: () => {},
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go(d) {
      const to = index + d
      if (to < 0 || to >= entries.length) return
      const land = () => { index = to; h.onpop(entries[index].state) }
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

  test(`開內頁：每層推一筆記錄、第 4 格換成標題（${mode}）`, () => {
    const t = build({ sync })
    assert.equal(t.label(), null, '還沒有內頁時第 4 格照原本的「通知」')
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
    assert.equal(t.label(), '使用指引', '退一層回到篇目列表')
    assert.equal(t.ctl.held(), 1)
    assert.equal(t.ctl.back(), true); settle(t.history)
    assert.equal(t.st.viewing, false)
    assert.equal(t.st.fourth, null, '退過第一層就收起')
    assert.equal(t.label(), null, '第 4 格變回通知')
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
    assert.equal(ran, sync ? 1 : 0, '記錄還沒退完不能先做')
    settle(t.history)
    assert.equal(ran, 1)
    assert.equal(t.st.viewing, false)
    assert.equal(t.history.index, 0)
    assert.equal(t.label(), '開始使用 ASN', '內容留著，第 4 格字不變')
    assert.equal(t.st.fourth.leftAt, t.env.clock, '從這一刻開始計時')
    assert.equal(t.ctl.resume(), true)
    assert.equal(t.history.index, 2, '兩層各推回一筆')
    assert.equal(t.st.viewing, true)
    assert.equal(t.st.fourth.leftAt, 0, '回來就取消計時')
  })

  test(`已在看一個內頁再開另一個：先退掉舊的、退完才推新的（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    assert.equal(t.ctl.open(SETTING_ME), true)
    settle(t.history)
    assert.equal(t.label(), '個人')
    assert.equal(t.history.index, 1, '只剩新內頁那一層')
    assert.equal(t.st.viewing, true)
  })

  test(`離開後系統前進：內容還留著就照記錄重開（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(GUIDE_START)
    t.ctl.leave({}); settle(t.history)
    assert.equal(t.st.viewing, false)
    t.history.forward(); settle(t.history)
    assert.equal(t.st.viewing, true)
    assert.equal(t.label(), '使用指引', '前進一步回到記錄上的第 1 層（篇目列表）')
    assert.equal(t.ctl.held(), 1)
  })

  test(`寬度跨過窄版門檻：留在記錄裡的筆數不再有意義，popstate 不動畫面（${mode}）`, () => {
    const t = build({ sync })
    t.ctl.open(SETTING_ME)
    t.env.narrow = false
    t.history.back(); settle(t.history)
    assert.equal(t.st.viewing, true, '並排時不動內頁狀態')
    assert.equal(t.label(), '個人')
  })
}

test('內頁往裡走一層：推一筆；取代目前這層不多推', () => {
  const t = build()
  t.ctl.open(guidePage(''))
  assert.equal(t.history.size, 2)
  assert.equal(t.ctl.pushLayer(GUIDE_START), true)
  assert.equal(t.history.size, 3)
  assert.equal(t.ctl.held(), 2)
  assert.equal(t.ctl.pushLayer(guidePage('start'), { replace: true }), true)
  assert.equal(t.history.size, 3, '取代不多推')
  assert.equal(t.ctl.pushLayer({ kind: 'nope' }), false, '描述不合法不動')
})

test('不該開的時候回 false、也不推記錄', () => {
  const bad = build()
  assert.equal(bad.ctl.open({ kind: 'nope' }), false)
  assert.equal(bad.ctl.open(null), false)
  assert.equal(bad.history.size, 1)
  const wide = build({ narrow: false })
  assert.equal(wide.ctl.open(SETTING_ME), false, '並排不用借第 4 格')
  const inChat = build({ column: 'chat' })
  assert.equal(inChat.ctl.open(SETTING_ME), false, '對話欄開著不能開（內頁蓋的是名單欄）')
  assert.equal(inChat.history.size, 1)
  const busy = build({ sync: false })
  busy.ctl.open(SETTING_ME)
  busy.ctl.leave({})
  assert.equal(busy.ctl.busy(), true)
  assert.equal(busy.ctl.open(guidePage('')), false, '正在退記錄時不再開')
  assert.equal(busy.ctl.back(), false)
  assert.equal(busy.ctl.resume(), false)
})

test('離開 3 分鐘沒回來：第 4 格變回通知；正在看時不收', () => {
  const t = build()
  t.ctl.open(SETTING_ME)
  t.env.clock += FOURTH_KEEP_MS * 2
  assert.equal(t.ctl.check(), false, '正在看內頁，再久都不收')
  t.ctl.leave({})
  assert.equal(FOURTH_KEEP_MS, 180000, '保留 3 分鐘（和手機同一個數字）')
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
