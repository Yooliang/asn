// 電腦窄版的返回（#3181 階段 3a 的 4b，lib/roster/narrow-back.mjs）：名單是底層，進對話推一筆瀏覽記錄，退掉那一筆回名單；
// 寬度跨過窄版門檻後，留在記錄裡的那一筆之後的 popstate 一律不動畫面。
// 這裡用假的瀏覽記錄（可以選擇「同步回 popstate」或「排隊、測試叫 flush 才回」兩種），窄不窄與哪一欄走真的 narrowShell／onDesktopResize（跟名單頁同一份規則）；
// 真的瀏覽器的 history.back 由冒煙的 narrow-back 探測驗（test/smoke/probes/narrowBack.mjs）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { jsSource } from '../helpers/js-module.mjs'
import { createNarrowBack, NARROW_CHAT } from '../../ui/lib/roster/narrow-back.mjs'
import { narrowShell, onDesktopResize } from '../../ui/lib/roster/narrow-shell.mjs'
import { SINGLE_PANE_BELOW } from '../../ui/lib/roster/merge.mjs'

const NARROW = 500, WIDE = 900

/** 假的瀏覽記錄：entries／index、pushState 會丟掉前進的記錄；back／go 可以同步或排隊回 popstate */
function fakeHistory({ sync = false, initial = null } = {}) {
  const entries = [{ state: initial }]
  let index = 0
  const queue = []
  const h = {
    get state() { return entries[index].state },
    get index() { return index },
    get size() { return entries.length },
    calls: { back: 0 },
    onpop: () => {},
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    go(d) {
      const to = index + d
      if (to < 0 || to >= entries.length) return
      const land = () => { index = to; h.onpop(entries[index].state) }
      if (sync) land(); else queue.push(land)
    },
    back() { h.calls.back++; h.go(-1) },
    forward() { h.go(1) },
    flush() { while (queue.length) queue.shift()() },
  }
  return h
}

/** 名單頁的最小狀態（ui／win／pane 同名頁面裡的欄位）接上真的窄殼規則 */
function build({ sync = false, mode = 'merged', width = NARROW, tabs = [], active = '', showList = false, initial = null } = {}) {
  const ui = { mode, tabs: [...tabs], active }, win = { width }, pane = { showList }
  const shell = () => narrowShell({ mode: ui.mode, width: win.width, active: ui.active, hasTabs: ui.tabs.length > 0, showList: pane.showList })
  const history = fakeHistory({ sync, initial })
  const ctl = createNarrowBack({
    history,
    isNarrow: () => shell().narrow,
    column: () => shell().column,
    hasChat: () => ui.tabs.length > 0,
    showList: () => { pane.showList = true },
    showChat: () => { pane.showList = false },
  })
  history.onpop = state => ctl.onPop(state)
  // 跟頁面一樣：開對話分頁再切到右邊
  const open = id => { if (!ui.tabs.includes(id)) ui.tabs.push(id); ui.active = id; ctl.enter() }
  const resize = width => onDesktopResize({ win, pane, mode: ui.mode }, width)
  return { ui, win, pane, history, ctl, shell, open, resize, column: () => shell().column }
}

for (const sync of [false, true]) {
  const how = sync ? '同步回 popstate' : '排隊回 popstate'

  test(`進對話：窄版從名單進對話切到右邊並推一筆記錄；再進別的對話不疊（${how}）`, () => {
    const w = build({ sync })
    assert.equal(w.column(), 'list', '一開始沒有對話，只有名單')
    w.open('a')
    assert.equal(w.column(), 'chat')
    assert.equal(w.history.size, 2, '底層（名單）加推的一筆')
    assert.equal(w.history.state.asnNarrow, NARROW_CHAT)
    assert.equal(w.ctl.pushed(), true)
    w.open('b')
    assert.equal(w.history.size, 2, '已經推過，不再疊一筆')
  })

  test(`返回名單：退掉那一筆、等 popstate 回來才切到名單，退完記錄回到底層（${how}）`, () => {
    const w = build({ sync })
    w.open('a')
    w.ctl.back()
    if (!sync) {
      assert.equal(w.column(), 'chat', '還沒退完，畫面先不動')
      assert.equal(w.ctl.busy(), true)
      assert.equal(w.history.index, 1)
      w.history.flush()
    }
    assert.equal(w.column(), 'list')
    assert.equal(w.history.index, 0)
    assert.equal(w.history.state, null)
    assert.equal(w.ctl.pushed(), false)
    assert.equal(w.ctl.busy(), false)
    assert.equal(w.history.calls.back, 1, '只退了一次')
  })

  test(`系統返回（滑鼠側鍵、Alt+←）：沒有人在等的 popstate 也回到名單（${how}）`, () => {
    const w = build({ sync })
    w.open('a')
    w.history.back()
    w.history.flush()
    assert.equal(w.column(), 'list')
    assert.equal(w.ctl.pushed(), false)
    assert.equal(w.pane.showList, true)
  })

  test(`系統前進：退回名單後按前進，有開著的對話就切回對話；沒有對話分頁就不動（${how}）`, () => {
    const w = build({ sync })
    w.open('a')
    w.history.back(); w.history.flush()
    assert.equal(w.column(), 'list')
    w.history.forward(); w.history.flush()
    assert.equal(w.column(), 'chat')
    assert.equal(w.ctl.pushed(), true)
    // 退回名單、關光對話後前進：沒東西可看，留在名單
    w.history.back(); w.history.flush()
    w.ui.tabs.length = 0; w.ui.active = ''
    assert.equal(w.pane.showList, true, '前提：退回名單後「返回名單」旗標是開著的')
    w.history.forward(); w.history.flush()
    assert.equal(w.column(), 'list')
    // 沒有對話分頁時 column() 不看旗標（一律是名單），所以只看欄位抓不到「前進時多切了一次」：要看旗標沒被動到
    assert.equal(w.pane.showList, true, '沒有對話分頁時，前進不去動「返回名單」旗標（hasChat 為假就不切）')
    assert.equal(w.ctl.pushed(), true, '但記錄走到了那一筆，要記得')
  })
}

test('並排（寬版）進對話不推記錄；分離模式不推記錄', () => {
  const wide = build({ width: WIDE })
  wide.open('a')
  assert.equal(wide.history.size, 1)
  assert.equal(wide.column(), '')
  assert.equal(wide.pane.showList, false)
  const split = build({ mode: 'split' })
  split.open('a')
  assert.equal(split.history.size, 1)
  assert.equal(split.column(), '')
})

test('退記錄的過程中又進對話：等退完再進，最後在對話、記錄只有底層加一筆', () => {
  const w = build()
  w.open('a')
  w.ctl.back()
  assert.equal(w.ctl.busy(), true)
  w.open('b')
  assert.equal(w.column(), 'chat', '退之前畫面不動')
  w.history.flush()
  return w.ctl.whenSettled().then(() => new Promise(r => setTimeout(r, 0))).then(() => {
    assert.equal(w.column(), 'chat', '進對話沒有被退完的 popstate 蓋回名單')
    assert.equal(w.history.size, 2)
    assert.equal(w.history.index, 1)
    assert.equal(w.ctl.pushed(), true)
  })
})

test('連按兩次返回只退一次（退的時候再按不再叫 history）', () => {
  const w = build()
  w.open('a')
  w.ctl.back(); w.ctl.back()
  assert.equal(w.history.calls.back, 1)
  w.history.flush()
  assert.equal(w.column(), 'list')
})

test('沒有推過那一筆就直接切到名單、不動瀏覽記錄（重開後就停在對話、跨過門檻重設後）', () => {
  const w = build({ tabs: ['a'], active: 'a' })
  assert.equal(w.column(), 'chat', '重開後有對話分頁，直接是對話欄')
  assert.equal(w.ctl.pushed(), false)
  w.ctl.back()
  assert.equal(w.column(), 'list')
  assert.equal(w.history.calls.back, 0)
  assert.equal(w.history.size, 1)
})

test('重新整理後記錄上留著推過的那一筆：認得它，返回就退它，不再多推一筆', () => {
  const w = build({ tabs: ['a'], active: 'a', initial: { asnNarrow: NARROW_CHAT } })
  assert.equal(w.ctl.pushed(), true)
  w.open('a')
  assert.equal(w.history.size, 1, '已經在推過的那一筆上')
})

test('寬度跨過門檻：寬版收到的 popstate 不動畫面，只記下那一筆已經退掉', () => {
  const w = build()
  w.open('a')
  w.resize(WIDE)
  assert.equal(w.column(), '')
  assert.equal(w.ctl.pushed(), true, '寬版時記錄上還留著那一筆')
  w.history.back(); w.history.flush()
  assert.equal(w.pane.showList, false, '寬版的 popstate 不去改「返回名單」旗標')
  assert.equal(w.column(), '')
  assert.equal(w.ctl.pushed(), false, '但記錄真的退掉了，要記得')
  // 縮回窄版：跨過門檻重設成預設（有對話分頁就是對話欄），沒推過所以按返回直接切
  w.resize(NARROW)
  assert.equal(w.column(), 'chat')
  w.ctl.back()
  assert.equal(w.column(), 'list')
  assert.equal(w.history.calls.back, 1, '只有放寬時系統退的那一次，按返回沒再叫 history')
})

test('寬度跨過門檻：退記錄的當中放寬，晚到的 popstate 不去改「返回名單」旗標', () => {
  const w = build()
  w.open('a')
  w.ctl.back()   // 已經叫了 history.back，popstate 還在排隊
  assert.equal(w.ctl.busy(), true)
  w.resize(WIDE)
  w.history.flush()
  assert.equal(w.pane.showList, false, '放寬後旗標回到預設，晚到的 popstate 不能又把它設成「返回名單」')
  assert.equal(w.column(), '')
  assert.equal(w.ctl.pushed(), false, '記錄真的退掉了')
  assert.equal(w.ctl.busy(), false, '等待也收掉了')
})

test('寬度跨過門檻：留在記錄上的舊那一筆還在時，縮回窄版按返回就退掉它，不會多推一筆', () => {
  const w = build()
  w.open('a')
  w.resize(WIDE); w.resize(NARROW)
  assert.equal(w.column(), 'chat')
  assert.equal(w.ctl.pushed(), true)
  w.open('b')
  assert.equal(w.history.size, 2, '舊那一筆還在，不再疊')
  w.ctl.back(); w.history.flush()
  assert.equal(w.column(), 'list')
  assert.equal(w.history.index, 0)
})

test('剛好在門檻上：比門檻窄一格是窄版會推、剛好等於門檻是並排不推', () => {
  const narrow = build({ width: SINGLE_PANE_BELOW - 1 }); narrow.open('a')
  assert.equal(narrow.history.size, 2)
  const wide = build({ width: SINGLE_PANE_BELOW }); wide.open('a')
  assert.equal(wide.history.size, 1)
})

test('對話關光後（名單自己顯示）又從名單進對話：還是只有那一筆', () => {
  const w = build()
  w.open('a')
  w.ui.tabs.length = 0; w.ui.active = ''
  assert.equal(w.column(), 'list', '沒有對話分頁，窄版只顯示名單')
  w.open('b')
  assert.equal(w.history.size, 2)
  assert.equal(w.column(), 'chat')
  w.ctl.back(); w.history.flush()
  assert.equal(w.column(), 'list')
  assert.equal(w.history.index, 0)
})

// ---------- 接線：名單頁的原始碼 ----------
test('接線：名單頁的 popstate、回名單與進對話都走 narrowBack（拿掉就沒有返回記錄）', () => {
  const src = jsSource('ui/pages/list/list.js')
  assert.match(src, /export const narrowBack = createNarrowBack\(\{[\s\S]*?history: window\.history,[\s\S]*?isNarrow: \(\) => narrowNow\(\)\.narrow,[\s\S]*?column: \(\) => narrowNow\(\)\.column,/)
  // popstate 同時交給返回記錄與借第 4 格的內頁（#3183）；進對話正在看內頁時要先退掉內頁的記錄、退完才進
  assert.match(src, /window\.addEventListener\('popstate', e => \{ narrowBack\.onPop\(e\.state\); narrowFourth\.onPop\(e\.state\) \}\)/)
  assert.match(src, /export const enterChatPane = \(\) => \{\s*if \(!narrowFourthSt\.viewing\) \{ narrowBack\.enter\(\); return \}/, '沒開內頁就是原本的 narrowBack.enter')
  assert.match(src, /narrowFourth\.leave\(\{ run: narrowBack\.enter \}\)/, '開著內頁：先退掉內頁的記錄，退完才進對話')
  assert.match(src, /const backToList = \(\) => narrowBack\.back\(\)/)
  // 進對話的入口（開好友、群組、通知、終端、設定／指引、開窗中的暫時列）全走 enterChatPane
  for (const f of ['chat-open.mjs', 'ads-terms.mjs']) assert.match(fs.readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8'), /enterChatPane\(\)/, f)
  // 電腦窄版只有一處讀瀏覽記錄：不另外有人在名單頁 pushState／history.back
  const direct = src.split('\n').filter(l => /history\.(pushState|back|go|replaceState)\(/.test(l.replace(/\/\/.*$/, '')))
  assert.deepEqual(direct, [], '名單頁的瀏覽記錄只由 lib/roster/narrow-back.mjs 與 narrow-fourth.mjs 動')
})
