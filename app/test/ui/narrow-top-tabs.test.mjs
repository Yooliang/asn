// 窄版的對話頁上方也有四個大分頁（階段 3a 第 2 張，#3181，總單 #3179）。
// 做法：窄版只顯示對話時，名單窗格不再整個藏起來，而是縮成只剩 .top-tabs（夥伴／對話／設定／通知），放在對話上方、和手機一樣在最上面；
// 在那裡點分頁，除了換分頁還要回到名單（pickTop）。分頁列只有一份（list.html 裡同一個 nav），不另寫第二份。
// 守門讀原始碼；真的畫面（三套外觀、390／360／519 寬、點了回名單）由冒煙探針 mpane 在真瀏覽器裡驗。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const read = rel => fs.readFileSync(path.join(UI, rel), 'utf8').replaceAll('\r\n', '\n')
const css = rel => read(rel).replace(/\/\*[\s\S]*?\*\//g, '')                                           // 拿掉註解再比對
const code = rel => read(rel).split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n')

test('四個大分頁在 list.html 只有一份，點了走 pickTop，不是直接 goTop（窄版對話頁點了要回名單）', () => {
  const html = read('pages/list/list.html')
  assert.equal(html.split('class="top-tabs"').length - 1, 1, '分頁列只能有一份：對話頁上方是同一個 nav 用樣式搬出來，不是複製第二份')
  assert.match(html, /class="ttab"[^>]*@click="pickTop\(t\.key\)"/)
  assert.ok(!/@click="goTop\(/.test(html), '分頁按鈕不該直接叫 goTop：窄版對話頁點了要回名單，走 pickTop')
})

test('pickTop：先換分頁；只有「單窗格顯示對話」時才回到名單，並排或名單在前時就只是換分頁', () => {
  const voice = code('pages/list/use-devices-voice.mjs')
  assert.match(voice, /const pickTop = \(key, fromSwipe = false\) => \{\s*if \(!fromSwipe && swipeRef && narrowSwipeTargetKey\(swipeRef, TOP_TABS\.map\(t => t\.key\)\) !== key\) narrowClearSwipeTarget\(swipeRef\)\s*if \(paneOnly\.value === ''\) goTop\(key\); else narrowFourth\.whenIdle\(\(\) => pickNarrow\(key\)\)/, '#5363 非滑動導航（點分頁）先清滑動目標，免得軌道朝舊目標；滑動進來不清')
  assert.match(voice, /pick: key => pickTop\(key, true\)/, '#5363 滑動換頁走 pickTop 時標 fromSwipe，目標頁留到落地才清')
  assert.match(voice, /narrowFourth\.leave\(\{ run: \(\) => \{ if \(key === 'chats'\) \{ chatTab\.open\(\); return \} goTop\(key\); if \(paneOnly\.value === 'chat'\) backToList\(\) \} \}\)/)
  assert.match(voice, /useDevicesVoice\(\{ tab, goTop,/)
  assert.match(voice, /toggleDp, backToList, pickTop,/)
  const list = code('pages/list/list.js')
  assert.match(list, /useDevicesVoice\(\{ tab, goTop,/)
  assert.match(list, /backToList, pickTop, pageSrc/)
  assert.match(list, /backToList, pickTop, NOTICE_TAB/)
})

test('窄版對話頁的樣式：名單窗格只留手機分頁列看得見；名單在前時對話窗格照舊整個藏起來', () => {
  const base = css('parts/style-shell.css')
  assert.ok(!/\.shell\.only-chat\s*>\s*\.list-pane\s*\{[^}]*display:\s*none/.test(base), '窄版對話頁不能再把整個名單窗格藏起來，四個大分頁在裡面')
  assert.doesNotMatch(base, /\.shell\.only-chat\s*\{[^}]*flex-direction/, '#4954 切到對話頁不換外殼排列方向')
  assert.match(base, /\.shell\.only-chat\s*>\s*\.list-pane\s*>\s*:not\(\.m-tabs\)\s*\{[^}]*visibility:\s*hidden/)
  assert.match(base, /\.shell\.only-list\s*>\s*\.chat-area\s*\{[^}]*visibility:\s*hidden/)
  assert.match(base, /\.shell\.merged\.only-chat\s*>\s*\.list-pane\s*\{[^}]*width:\s*auto/)
})

test('LINE 外觀：窄版不再是左邊 60px 的直欄，底部有字分頁照手機，對話頁藏分頁列', () => {
  const line = css('themes/line/line.css')
  assert.doesNotMatch(line, /\.shell\.only-chat \.top-tabs/, '窄版對話頁不再用寬版直欄的分頁列')
  assert.match(line, /\.shell\.merged\.only-chat > \.list-pane,:root\[data-skin="line"\] \.shell\.merged\.only-list > \.list-pane\s*\{[^}]*width:\s*auto[^}]*padding-left:\s*0/)
  assert.match(line, /\.shell\[data-line-chat\] \.m-tabs\{visibility:hidden\}/)
  assert.match(line, /:root\[data-skin="line"\] \.m-tabs\{order:99/, 'LINE 分頁列靠 order 落到底部，和手機同一條')
})

test('冒煙探針認得「窄版對話頁名單窗格還露著分頁列」：判斷名單要看名單本身，不能只看窗格自己', () => {
  const mpane = read('../test/smoke/probes/mpane.mjs')
  const dnotice = read('../test/smoke/probes/dnotice.mjs')
  assert.match(mpane, /const both = listShown\(list\) && shown\(chat\)/)
  assert.match(mpane, /!tabsAbove\(\)/)
  assert.ok(!/\bshown\(list\)/.test(mpane), 'mpane 不該再用 shown(list) 判斷名單有沒有顯示')
  assert.ok(!/\bshown\(list\)/.test(dnotice), 'dnotice 不該再用 shown(list) 判斷名單有沒有顯示')
})
