// 窄殼最少狀態（#3180 階段 1，總單 #3179）：是否窄版、選中的夥伴、名單／對話哪一欄、窄版分頁；跨過寬度門檻只留選中的夥伴。
// 用真實的好友代號與整合視窗的真實門檻（520）；守門那組讀 pages/list 的原始碼，確認寬度只有一個來源。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SINGLE_PANE_BELOW, isNarrow, singlePane } from '../../ui/lib/roster/merge.mjs'
import { narrowShell, resizeState } from '../../ui/lib/roster/narrow-shell.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const read = rel => fs.readFileSync(path.join(UI, rel), 'utf8').replaceAll('\r\n', '\n')
// 拿掉整行註解與行尾註解再掃字（註解裡可以提到 window.innerWidth）
const code = text => text.split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n')

test('窄殼狀態：整合模式窄於門檻時一次只顯示一欄，選中的夥伴照實回報', () => {
  const at = (width, over = {}) => narrowShell({ mode: 'merged', width, active: 'W-網站', hasTabs: true, showList: false, ...over })
  assert.equal(SINGLE_PANE_BELOW, 520)
  assert.deepEqual(at(519), { narrow: true, selected: 'W-網站', column: 'chat', tab: 'chats' })
  assert.deepEqual(at(520), { narrow: false, selected: 'W-網站', column: '', tab: 'chats' })   // 剛好等於門檻不算窄
  assert.equal(at(519, { showList: true }).column, 'list')                                      // 按了返回名單
  assert.equal(at(519, { hasTabs: false, active: '' }).column, 'list')                          // 沒有開著的對話就停在名單
  assert.equal(at(519, { hasTabs: false, active: '' }).selected, '')
  assert.equal(at(300, { tab: 'notice' }).tab, 'notice')                                        // 窄版分頁照實帶出
  assert.equal(at(300, { tab: '壞值' }).tab, 'chats')                                           // 壞值回到預設的對話分頁
})

test('窄殼狀態：分開模式任何寬度都不算窄（沿用 singlePane 的語意）', () => {
  for (const width of [280, 360, 519, 900]) {
    const st = narrowShell({ mode: 'split', width, active: 'W-網站', hasTabs: true, showList: false })
    assert.equal(st.narrow, false)
    assert.equal(st.column, '')
  }
})

test('isNarrow 與 singlePane 在每個寬度上說法一致（抽出共用判斷後行為不變）', () => {
  for (const mode of ['merged', 'split', undefined, '壞值']) {
    for (let width = 200; width <= 800; width++) {
      for (const hasTabs of [true, false]) {
        assert.equal(isNarrow({ mode, width }), singlePane({ mode, width, hasTabs, showList: false }) !== '', `${mode} ${width} ${hasTabs}`)
      }
    }
  }
  assert.equal(isNarrow({ mode: 'merged', width: NaN }), false)   // 量不到寬度不當成窄版（跟原本的 !(width < 門檻) 一樣）
})

test('寬度跨過門檻：只留選中的夥伴，返回名單的旗標與窄版分頁回到預設', () => {
  const st = Object.freeze({ selected: 'W-網站二', showList: true, tab: 'me' })
  for (const [from, to] of [[520, 519], [519, 520], [900, 300], [300, 900]]) {
    assert.deepEqual(resizeState(st, { mode: 'merged', from, to }), { selected: 'W-網站二', showList: false, tab: 'chats' }, `${from}→${to}`)
  }
})

test('寬度沒跨過門檻：狀態原樣（拖視窗邊緣的每一格都不會重置）', () => {
  const st = { selected: 'W-網站二', showList: true, tab: 'me' }
  for (const [from, to] of [[600, 700], [520, 900], [519, 300], [400, 519]]) {
    assert.deepEqual(resizeState(st, { mode: 'merged', from, to }), st, `${from}→${to}`)
  }
})

test('分開模式拖寬度不重置（分開模式沒有窄版）', () => {
  const st = { selected: 'W-網站', showList: true, tab: 'notice' }
  assert.deepEqual(resizeState(st, { mode: 'split', from: 900, to: 300 }), st)
})

test('resizeState 不改傳入的物件，壞值收斂成預設', () => {
  const st = Object.freeze({ selected: 'W-網站', showList: true, tab: 'me' })
  const next = resizeState(st, { mode: 'merged', from: 800, to: 400 })
  assert.notEqual(next, st)
  assert.deepEqual(st, { selected: 'W-網站', showList: true, tab: 'me' })
  assert.deepEqual(resizeState({ selected: 7, showList: 'yes', tab: null }, { mode: 'merged', from: 600, to: 700 }), { selected: '', showList: true, tab: 'chats' })
  assert.deepEqual(resizeState(undefined, { mode: 'merged', from: 600, to: 700 }), { selected: '', showList: false, tab: 'chats' })
})

test('跨門檻重置的一整段操作（純函式；手機端接上時走這條）：返回名單 → 放寬 → 再縮窄，回到選中夥伴的對話', () => {
  let st = { selected: 'W-網站', showList: false }
  const view = width => narrowShell({ mode: 'merged', width, active: st.selected, hasTabs: true, showList: st.showList }).column
  const resize = (from, to) => { st = { ...st, ...resizeState(st, { mode: 'merged', from, to }) } }
  assert.equal(view(400), 'chat')
  st = { ...st, showList: true }                  // 使用者按「返回名單」
  assert.equal(view(400), 'list')
  resize(400, 800)                                // 放寬：並排
  assert.equal(view(800), '')
  resize(800, 400)                                // 再縮窄：選中的夥伴還在，旗標已重置
  assert.equal(st.selected, 'W-網站')
  assert.equal(view(400), 'chat')
})

test('電腦端維持舊行為：窄版按返回名單 → 放寬 → 再縮窄，仍停在名單（旗標不因跨門檻重置）', () => {
  // 電腦名單頁只更新寬度、不重置旗標：同一組狀態只換寬度，旗標照舊留著
  const state = { selected: 'W-網站', showList: true }
  const view = width => narrowShell({ mode: 'merged', width, active: state.selected, hasTabs: true, showList: state.showList }).column
  assert.equal(view(400), 'list')
  assert.equal(view(800), '')
  assert.equal(view(400), 'list')                 // 以前就是這樣：旗標一直留著
  // 守門：電腦端的 resize 監聽只改寬度，不叫 resizeState（拿掉這條會讓電腦端行為悄悄變掉）
  const roster = code(read('pages/list/core-roster.mjs'))
  assert.match(roster, /window\.addEventListener\('resize', \(\) => \{ win\.width = window\.innerWidth \}\)/)
  assert.ok(!/resizeState/.test(roster), 'core-roster 不該叫 resizeState：電腦端跨門檻不重置（#3180 ①，重置只在手機端接）')
  for (const name of ['use-devices-voice.mjs', 'chat-open.mjs']) assert.ok(!/resizeState/.test(code(read(`pages/list/${name}`))), name)
})

test('守門：名單頁的視窗寬度只有一個來源（core-roster 的 win），不各自讀 window.innerWidth、不直接叫 singlePane', () => {
  const dir = path.join(UI, 'pages', 'list')
  for (const name of fs.readdirSync(dir).filter(n => /\.m?js$/.test(n))) {
    const text = code(read(`pages/list/${name}`))
    if (name !== 'core-roster.mjs') assert.ok(!/window\.innerWidth/.test(text), `${name} 不該直接讀 window.innerWidth，改讀 core-roster 的 win.width`)
    assert.ok(!/\bsinglePane\b/.test(text), `${name} 不該直接叫 singlePane，窄版一律走 lib/roster/narrow-shell.mjs 的 narrowShell`)
  }
  const roster = code(read('pages/list/core-roster.mjs'))
  assert.match(roster, /export const win = reactive\(\{ width: window\.innerWidth \}\)/)
  const voice = code(read('pages/list/use-devices-voice.mjs'))
  const open = code(read('pages/list/chat-open.mjs'))
  assert.match(voice, /narrowShell\(\{[^}]*width: win\.width/)
  assert.match(open, /narrowShell\(\{[^}]*width: win\.width/)
  assert.match(open, /sideAutoFolded\(\{[^}]*width: win\.width/)
})
