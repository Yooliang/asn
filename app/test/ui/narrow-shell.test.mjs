// 窄殼最少狀態（#3180 階段 1，總單 #3179）：是否窄版、選中的夥伴、名單／對話哪一欄、窄版分頁；跨過寬度門檻只留選中的夥伴。
// 用真實的好友代號與整合視窗的真實門檻（780，#4095）；守門那組讀 pages/list 的原始碼，確認寬度只有一個來源。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SINGLE_PANE_BELOW, isNarrow, singlePane } from '../../ui/lib/roster/merge.mjs'
import { narrowShell, onDesktopResize, resizeState } from '../../ui/lib/roster/narrow-shell.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const read = rel => fs.readFileSync(path.join(UI, rel), 'utf8').replaceAll('\r\n', '\n')
// 拿掉整行註解與行尾註解再掃字（註解裡可以提到 window.innerWidth）
const code = text => text.split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n')

test('窄殼狀態：整合模式窄於門檻時一次只顯示一欄，選中的夥伴照實回報', () => {
  const at = (width, over = {}) => narrowShell({ mode: 'merged', width, active: 'W-網站', hasTabs: true, showList: false, ...over })
  assert.equal(SINGLE_PANE_BELOW, 780)
  assert.deepEqual(at(779), { narrow: true, selected: 'W-網站', column: 'chat', tab: 'chats' })
  assert.deepEqual(at(780), { narrow: false, selected: 'W-網站', column: '', tab: 'chats' })   // 剛好等於門檻不算窄
  assert.equal(at(519, { showList: true }).column, 'list')                                      // 按了返回名單
  assert.equal(at(519, { hasTabs: false, active: '' }).column, 'list')                          // 沒有開著的對話就停在名單
  assert.equal(at(519, { hasTabs: false, active: '' }).selected, '')
  assert.equal(at(300, { tab: 'notice' }).tab, 'notice')                                        // 窄版分頁照實帶出
  assert.equal(at(300, { tab: '壞值' }).tab, 'chats')                                           // 壞值回到預設的對話分頁
})

test('窄殼狀態：分開模式任何寬度都不算窄（沿用 singlePane 的語意）', () => {
  for (const width of [280, 360, 779, 900]) {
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
  for (const [from, to] of [[780, 779], [779, 780], [900, 300], [300, 900]]) {
    assert.deepEqual(resizeState(st, { mode: 'merged', from, to }), { selected: 'W-網站二', showList: false, tab: 'chats' }, `${from}→${to}`)
  }
})

test('寬度沒跨過門檻：狀態原樣（拖視窗邊緣的每一格都不會重置）', () => {
  const st = { selected: 'W-網站二', showList: true, tab: 'me' }
  for (const [from, to] of [[600, 700], [780, 900], [779, 300], [400, 779]]) {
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

// ---- 電腦端接上 resizeState（階段 3a，#3181；追蹤單 #3206）：用電腦名單頁真正叫的那個函式 onDesktopResize ----
// win／pane 就是 core-roster 裡 reactive 物件的形狀（{ width }、{ showList }）；跑起來的是正式碼，不是另寫一份
const desktop = (mode = 'merged', width = 400) => {
  const win = { width }, pane = { showList: false }
  const resize = to => onDesktopResize({ win, pane, mode }, to)
  const column = () => narrowShell({ mode, width: win.width, active: 'W-網站', hasTabs: true, showList: pane.showList }).column
  return { win, pane, resize, column }
}

test('電腦端跨門檻：窄版按返回名單 → 放寬 → 再縮窄，回到選中夥伴的對話（旗標跨門檻重置，以前會一直停在名單）', () => {
  const d = desktop()
  assert.equal(d.column(), 'chat')
  d.pane.showList = true                          // 使用者按「返回名單」
  assert.equal(d.column(), 'list')
  d.resize(800)                                   // 放寬：並排
  assert.equal(d.win.width, 800)
  assert.equal(d.column(), '')
  assert.equal(d.pane.showList, false)            // 跨過門檻就重置
  d.resize(400)                                   // 再縮窄：回到選中夥伴的對話，不是名單
  assert.equal(d.column(), 'chat')
})

test('電腦端沒跨門檻：拖視窗邊緣的每一格都不重置；寬度照常更新', () => {
  const d = desktop()
  d.pane.showList = true
  for (const to of [450, 519, 300, 280]) {
    d.resize(to)
    assert.equal(d.win.width, to)
    assert.equal(d.pane.showList, true, `${to}：沒跨門檻，旗標要留著`)
    assert.equal(d.column(), 'list')
  }
  const wide = desktop('merged', 800)             // 並排下拖寬度也不動旗標（旗標本來就沒用到）
  wide.pane.showList = true
  wide.resize(900)
  assert.equal(wide.pane.showList, true)
})

test('電腦端剛好在門檻：780 以上算並排，跨到 779 才重置', () => {
  const d = desktop('merged', 780)
  d.pane.showList = true
  d.resize(781)
  assert.equal(d.pane.showList, true)             // 780→781 都是並排
  d.resize(779)
  assert.equal(d.pane.showList, false)            // 並排→窄版：跨過門檻
})

test('電腦端分開模式：任何寬度都不重置（分開模式沒有窄版）', () => {
  const d = desktop('split', 900)
  d.pane.showList = true
  d.resize(300)
  d.resize(900)
  assert.equal(d.pane.showList, true)
})

test('守門：電腦名單頁的 resize 監聽走 onDesktopResize（拿掉接線，跨門檻就不重置了）；別的檔案不叫 resizeState', () => {
  const roster = code(read('pages/list/core-roster.mjs'))
  assert.match(roster, /window\.addEventListener\('resize', \(\) => onDesktopResize\(\{ win, pane, mode: ui\.mode \}, viewWidth\(\)\)\)/)
  assert.match(roster, /import \{ narrowShell, onDesktopResize \} from '\.\.\/\.\.\/lib\/roster\/narrow-shell\.mjs'/)
  assert.ok(!/win\.width = window\.innerWidth/.test(roster), 'core-roster 不該自己寫寬度，走 onDesktopResize（單一出口）')
  for (const name of fs.readdirSync(path.join(UI, 'pages', 'list')).filter(n => /\.m?js$/.test(n) && n !== 'core-roster.mjs')) {
    assert.ok(!/resizeState|onDesktopResize/.test(code(read(`pages/list/${name}`))), `${name} 不該自己叫 resizeState／onDesktopResize：跨門檻的重置只在 core-roster 的 resize 監聽接一次`)
  }
})

test('守門：名單頁的視窗寬度只有一個來源（core-roster 的 win），不各自讀 window.innerWidth、不直接叫 singlePane', () => {
  const dir = path.join(UI, 'pages', 'list')
  for (const name of fs.readdirSync(dir).filter(n => /\.m?js$/.test(n))) {
    const text = code(read(`pages/list/${name}`))
    if (name !== 'core-roster.mjs') assert.ok(!/window\.innerWidth/.test(text), `${name} 不該直接讀 window.innerWidth，改讀 core-roster 的 win.width`)
    assert.ok(!/\bsinglePane\b/.test(text), `${name} 不該直接叫 singlePane，窄版一律走 lib/roster/narrow-shell.mjs 的 narrowShell`)
  }
  const roster = code(read('pages/list/core-roster.mjs'))
  assert.match(roster, /const viewWidth = \(\) => \(isPhone \? Math\.min\(window\.innerWidth, SINGLE_PANE_BELOW - 1\) : window\.innerWidth\)/)
  assert.match(roster, /export const win = reactive\(\{ width: viewWidth\(\) \}\)/)
  assert.equal(roster.match(/window\.innerWidth/g).length, 2, 'core-roster 只在 viewWidth 裡讀 window.innerWidth')
  const voice = code(read('pages/list/use-devices-voice.mjs'))
  const open = code(read('pages/list/chat-open.mjs'))
  assert.match(voice, /narrowShell\(\{[^}]*width: win\.width/)
  assert.match(open, /narrowShell\(\{[^}]*width: win\.width/)
  assert.match(open, /sideAutoFolded\(\{[^}]*width: win\.width/)
})
