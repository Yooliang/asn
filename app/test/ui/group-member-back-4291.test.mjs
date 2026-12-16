import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { jsSource } from '../helpers/js-module.mjs'
import { createNarrowBack, NARROW_CHAT } from '../../ui/lib/roster/narrow-back.mjs'
import { narrowShell } from '../../ui/lib/roster/narrow-shell.mjs'

const NARROW = 500, WIDE = 900
const ROOM = 'room:r1', BOB = 'P/bob', CAT = 'P/cat'

function rig({ sync = false, width = NARROW } = {}) {
  const entries = [{ state: null }]
  let index = 0
  const queue = []
  const history = {
    get state() { return entries[index].state },
    pushState(state) { entries.splice(index + 1); entries.push({ state: structuredClone(state) }); index++ },
    replaceState(state) { entries[index] = { state: structuredClone(state) } },
    go(d) {
      const to = index + d
      if (to < 0 || to >= entries.length) return
      const land = () => { index = to; ctl.onPop(entries[index].state) }
      if (sync) land(); else queue.push(land)
    },
    back() { history.go(-1) },
    forward() { history.go(1) },
  }
  const ui = { mode: 'merged', tabs: [], active: '' }, win = { width }, pane = { showList: false }
  const shell = () => narrowShell({ mode: ui.mode, width: win.width, active: ui.active, hasTabs: ui.tabs.length > 0, showList: pane.showList })
  const nav = { sheet: '' }
  const ctl = createNarrowBack({
    history,
    isNarrow: () => shell().narrow,
    column: () => shell().column,
    hasChat: () => ui.tabs.length > 0,
    showList: () => { pane.showList = true },
    showChat: () => { pane.showList = false },
    showChatOf: id => { if (!ui.tabs.includes(id)) return false; ui.active = id; return true },
    setSheet: record => { nav.sheet = record },
  })
  const flush = () => { while (queue.length) queue.shift()() }
  const open = id => { if (!ui.tabs.includes(id)) ui.tabs.push(id); ui.active = id; ctl.enter() }
  const member = id => { ctl.jump(ui.active, id); open(id) }
  const press = () => { history.back(); flush() }
  return { ui, pane, nav, ctl, history, flush, open, member, press, column: () => shell().column, depth: () => index, size: () => entries.length, states: () => entries.map(e => e.state) }
}

for (const sync of [false, true]) {
  const how = sync ? '同步回 popstate' : '排隊回 popstate'

  test(`#4291 窄版群組點成員：返回鍵先回群組、再按一次回名單（${how}）`, () => {
    const t = rig({ sync })
    t.open(ROOM)
    t.member(BOB)
    assert.deepEqual([t.ui.active, t.column(), t.depth()], [BOB, 'chat', 2], '跳到成員的對話，多推一筆')
    assert.deepEqual(t.history.state, { asnNarrow: NARROW_CHAT, jumpFrom: ROOM, jumpTo: BOB })
    t.press()
    assert.deepEqual([t.ui.active, t.column(), t.depth(), t.ctl.pushed(), t.ctl.jumped(), t.ctl.busy()], [ROOM, 'chat', 1, true, null, false], '第一下返回回到群組，還在對話那一筆上')
    t.press()
    assert.deepEqual([t.column(), t.depth(), t.ctl.pushed(), t.ctl.busy()], ['list', 0, false, false], '第二下返回回到名單')
  })

  test(`#4291 窄版群組點成員：群組分頁已經關了，返回直接回名單、記錄退到底（${how}）`, () => {
    const t = rig({ sync })
    t.open(ROOM)
    t.member(BOB)
    t.ui.tabs = t.ui.tabs.filter(id => id !== ROOM)
    t.press()
    t.flush()
    assert.deepEqual([t.column(), t.depth(), t.ctl.pushed(), t.ctl.busy()], ['list', 0, false, false])
  })

  test(`#4291 窄版群組點成員：畫面上的「‹ 名單」一次退兩筆回名單（${how}）`, () => {
    const t = rig({ sync })
    t.open(ROOM)
    t.member(BOB)
    t.ctl.back()
    t.flush()
    assert.deepEqual([t.column(), t.depth(), t.ctl.pushed(), t.ctl.busy()], ['list', 0, false, false])
  })
}

test('#4291 窄版群組點成員：連跳兩次只留一筆跳轉記錄，返回回到上一段對話再回名單', () => {
  const t = rig()
  t.open(ROOM)
  t.member(BOB)
  t.open('room:r2')
  t.member(CAT)
  assert.deepEqual([t.depth(), t.size()], [2, 3], '記錄最多底層加兩筆')
  assert.deepEqual(t.history.state, { asnNarrow: NARROW_CHAT, jumpFrom: 'room:r2', jumpTo: CAT })
  t.press()
  assert.deepEqual([t.ui.active, t.column(), t.depth()], ['room:r2', 'chat', 1])
  t.press()
  assert.deepEqual([t.column(), t.depth()], ['list', 0])
})

test('#4291 窄版群組點成員：跳過去開了抽屜，返回先收抽屜、再回群組', () => {
  const t = rig()
  t.open(ROOM)
  t.member(BOB)
  assert.equal(t.ctl.pushSheet('usage'), true)
  assert.equal(t.nav.sheet, 'usage')
  assert.equal(t.ctl.jump(BOB, CAT), false, '抽屜開著不另推跳轉記錄')
  t.press()
  assert.deepEqual([t.nav.sheet, t.ui.active, t.column(), t.depth()], ['', BOB, 'chat', 2], '只收抽屜')
  t.press()
  assert.deepEqual([t.ui.active, t.column(), t.depth()], [ROOM, 'chat', 1], '再按回群組')
})

test('#4291 窄版群組點成員：退回群組後按前進，回到成員的對話', () => {
  const t = rig()
  t.open(ROOM)
  t.member(BOB)
  t.press()
  assert.equal(t.ui.active, ROOM)
  t.history.forward(); t.flush()
  assert.deepEqual([t.ui.active, t.column(), t.depth()], [BOB, 'chat', 2])
})

test('#4291 並排（寬版）點成員不推記錄', () => {
  const t = rig({ width: WIDE })
  t.open(ROOM)
  t.member(BOB)
  assert.deepEqual([t.size(), t.ui.active, t.column(), t.ctl.jumped()], [1, BOB, '', null])
})

test('#4291 接線：群組點成員走 narrowBack.jump，返回時由名單頁切回群組分頁', () => {
  const open = fs.readFileSync(new URL('../../ui/pages/list/chat-open.mjs', import.meta.url), 'utf8')
  assert.match(open, /export function openMember\(key, partnerId\) \{[\s\S]*?narrowBack\.jump\(ui\.active, id\)[\s\S]*?void openChat\(id\)/)
  assert.match(open, /setChatBack\(id => \{\s*if \(!ui\.tabs\.includes\(id\)\) return false\s*activateTab\(id\)\s*return true\s*\}\)/)
  const roster = jsSource('ui/pages/list/list.js')
  assert.match(roster, /export const narrowBack = createNarrowBack\(\{[\s\S]*?showChatOf: id => chatBack\(id\),/)
  assert.match(roster, /export const setChatBack = f => \{ chatBack = f \}/)
})
