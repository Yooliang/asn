import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TABS } from '../../ui/lib/mobile/mobile.mjs'
import { topOf } from '../../ui/lib/roster/tabs.mjs'
import { narrowRestoreTop, narrowSaveTab, rememberNarrowTab } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { narrowShell } from '../../ui/lib/roster/narrow-shell.mjs'
import { createNarrowChatTab } from '../../ui/lib/roster/narrow-chat-tab.mjs'
import { nextTick, reactive, watch } from 'vue'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4291 第 9 項：窄版存的是手機分頁鍵（跟舊手機頁同一個 navTab），讀回來換成清單頁的大分頁', () => {
  const save = (chatShown, tab) => narrowSaveTab(chatShown, topOf(tab))
  assert.equal(save(false, 'node-a'), 'list')
  assert.equal(save(false, 'chats'), 'chats')
  assert.equal(save(false, 'settings'), 'me')
  assert.equal(save(false, 'guide'), 'me')
  assert.equal(save(false, 'notice'), 'notice')
  assert.equal(save(true, 'node-a'), 'chats')
  for (const t of TABS) assert.ok(TABS.includes(narrowSaveTab(false, narrowRestoreTop(t))))
  assert.deepEqual(TABS.map(narrowRestoreTop), ['partners', 'chats', 'settings', 'notice'])
  assert.equal(narrowRestoreTop('page'), 'notice')
  assert.equal(narrowRestoreTop('亂寫'), 'chats')
  assert.equal(narrowRestoreTop(undefined), '')
  assert.equal(narrowRestoreTop(''), '')
  assert.equal(narrowRestoreTop(3), '')
})

test('#4291 第 9 項：開 app 先切回上次的大分頁，之後換分頁就存；沒存過就不動', () => {
  const run = saved => {
    const picks = [], saves = [], watchers = [], lists = []
    rememberNarrowTab({ saved, now: () => 'x', pick: k => picks.push(k), list: () => lists.push(picks.length), save: k => saves.push(k), watch: (src, fn) => watchers.push({ src, fn }) })
    return { picks, saves, watchers, lists }
  }
  const a = run('me')
  assert.deepEqual(a.picks, ['settings'])
  assert.deepEqual(a.lists, [0])
  assert.deepEqual(a.saves, [])
  assert.equal(a.watchers.length, 1)
  assert.equal(a.watchers[0].src(), 'x')
  a.watchers[0].fn('notice')
  a.watchers[0].fn('')
  assert.deepEqual(a.saves, ['notice'])
  assert.deepEqual(run(undefined).picks, [])
  assert.deepEqual(run(undefined).lists, [])
  assert.deepEqual(run('page').picks, ['notice'])
  assert.deepEqual(run('chats').lists, [])
})

test('#4291 第 9 項：還原大分頁之後，開機的對話分頁還原把 showing 翻成 true，也不蓋掉存的大分頁、不把 navTab 改存成 chats', async () => {
  const boot = async saved => {
    const st = reactive({ tab: 'partners', tabs: [], active: '', showList: false })
    const column = () => narrowShell({ mode: 'merged', width: 375, active: st.active, hasTabs: st.tabs.length > 0, showList: st.showList }).column
    const chatTab = createNarrowChatTab({
      column, active: () => st.active, tabs: () => st.tabs, tab: () => st.tab, isChat: id => id === 'f1',
      goTop: k => { st.tab = k }, openChat: () => {}, backToList: () => { st.showList = true },
    })
    const saves = []
    rememberNarrowTab({
      saved, watch, save: k => saves.push(k), list: () => { st.showList = true },
      pick: k => { if (k === 'chats') chatTab.open(); else st.tab = k },
      now: () => narrowSaveTab(chatTab.showing(), topOf(st.tab)),
    })
    await nextTick()
    st.tabs = ['f1']
    st.active = 'f1'
    await nextTick()
    return { saves, column: column(), showing: chatTab.showing(), tab: st.tab }
  }
  for (const [saved, tab] of [['list', 'partners'], ['me', 'settings'], ['notice', 'notice'], ['page', 'notice']]) {
    const r = await boot(saved)
    assert.deepEqual({ column: r.column, showing: r.showing, tab: r.tab, saves: r.saves }, { column: 'list', showing: false, tab, saves: [] }, saved)
  }
  const c = await boot('chats')
  assert.equal(c.column, 'chat')
  assert.equal(c.showing, true)
  assert.ok(c.saves.every(k => k === 'chats'))
})

test('#4291 第 9 項：清單頁在手機上接上存與還原（走點分頁同一條 pickTop，存進 me 的 navTab）；電腦不接', () => {
  const src = read('pages/list/use-devices-voice.mjs')
  const at = src.indexOf('rememberNarrowTab({')
  assert.ok(at > 0, '沒有接上 rememberNarrowTab')
  const call = src.slice(src.lastIndexOf('\n', at), src.indexOf('\n    })', at))
  assert.match(call, /if \(isPhone\) rememberNarrowTab\(\{/)
  assert.match(call, /saved: savedMe\.navTab/)
  assert.match(call, /pick: pickTop/)
  assert.match(call, /list: backToList/)
  assert.match(call, /narrowSaveTab\(chatTab\.showing\(\), topOf\(tab\.value\)\)/)
  assert.match(call, /patchWithFallback\(meStore, \{ navTab \}/)
  assert.ok(at > src.indexOf('const pickNarrow = '), 'pickTop 要先定義好才能還原')
})
