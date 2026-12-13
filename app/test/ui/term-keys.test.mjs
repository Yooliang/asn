// 手機看終端的按鍵區、複製畫面文字、網址與數字鈕（#1512 B、#2737、#2738）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hasIcon } from '../../ui/lib/chat/line-icons.mjs'
import { TERM_KEYS, KEYS_TEXT, LOGIN_HOSTS, LOGIN_MAX, URL_SHORT, joinWrapped, stripAnsi, findLoginUrls, findNumberedOptions, numberKeys, numberKeySpan, urlButtonLabel, urlRowView, droppedGrew } from '../../ui/lib/term/term-keys.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { CONFIRM_NO_DEFAULT } from '../../ui/lib/core/ui-kit.mjs'
import { URLS_TEXT } from '../../ui/pages/m/use-urls-sheet.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('按鍵區第一列：上、下、Esc、Enter 四顆（數字鈕不再常駐），送的是固定的按鍵', () => {
  assert.deepEqual(TERM_KEYS.map(k => k.label), ['↑', '↓', 'Esc', 'Enter'])
  assert.deepEqual(TERM_KEYS.map(k => k.seq), ['\x1b[A', '\x1b[B', '\x1b', '\r'])
  for (const k of TERM_KEYS) assert.ok(k.aria && !/[A-Za-z]{4,}/.test(k.aria.replace(/Esc|Enter/g, '')), k.aria)
})

test('折行接回：寫滿一列的接下一列；分隔線不算；每列尾空白和最後的空行拿掉', () => {
  const url = 'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz'
  const rows = [url.slice(0, 30), url.slice(30, 60), url.slice(60), '', '─'.repeat(30), '下一行   ', '', '']
  assert.equal(joinWrapped(rows.join('\n'), 30), [url, '', '─'.repeat(30), '下一行'].join('\n'))
  // 全形字：10 個字＝20 格，寫滿
  assert.equal(joinWrapped('一二三四五六七八九十\n接著', 20), '一二三四五六七八九十接著')
  assert.equal(joinWrapped('一二三\n不接', 20), '一二三\n不接')
  // 欄數不明：不接
  assert.equal(joinWrapped('a'.repeat(20) + '\nb', 0), 'a'.repeat(20) + '\nb')
  assert.equal(joinWrapped('x\r\ny', 80), 'x\ny')
})

test('登入網址：只收 https、官方網域、沒有帳密；結尾標點拿掉；重複的只留一個；最多八個（兩個以上時下方清單可捲動，#2738）', () => {
  const ok = 'https://claude.ai/oauth/authorize?code=true&client_id=abc'
  assert.deepEqual(findLoginUrls(`請開 ${ok}。`), [{ url: ok, host: 'claude.ai' }])
  assert.deepEqual(findLoginUrls(`(${ok}) 再一次 ${ok}`).map(u => u.url), [ok])
  for (const bad of [
    'http://claude.ai/oauth/authorize',
    'https://claude.ai.evil.com/oauth',
    'https://evil.com/?r=https//claude.ai',
    'https://user:pw@claude.ai/oauth',
    'https://sub.claude.ai/oauth',
    'https://xn--claude-ai.com/',
  ]) assert.deepEqual(findLoginUrls(bad), [], bad)
  // 白名單一個字沒動（#2738 只放寬個數，不放寬網域）：五個官方網域，順序與寫法都固定
  assert.deepEqual([...LOGIN_HOSTS], ['claude.ai', 'claude.com', 'console.anthropic.com', 'platform.claude.com', 'auth.openai.com'])
  assert.equal(LOGIN_MAX, 8)
  const many = LOGIN_HOSTS.map(h => `https://${h}/login`).join(' ')
  assert.equal(findLoginUrls(many).length, 5, '五個網域的網址同時在畫面上：都收')
  assert.deepEqual(findLoginUrls(many).map(u => u.host), [...LOGIN_HOSTS])
  const nine = Array.from({ length: 9 }, (_, i) => `https://claude.ai/code/session_${i}`).join(' ')
  assert.equal(findLoginUrls(nine).length, LOGIN_MAX, '同一個網域的九個網址：只收前八個')
  assert.deepEqual(findLoginUrls(''), [])
  assert.deepEqual(findLoginUrls(null), [])
})

test('#2737 網址按鈕：格子上只寫簡短網域，完整網域加路徑放長按提示與讀屏說法；問號、井字號後面的不顯示；字裡沒有「登入」', () => {
  // 畫面上偵測到的網址也可能是遠端控制連結、文件連結（不一定是登入用）：按鈕字不假設用途
  const real = 'https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&state=s#frag'
  assert.deepEqual(urlButtonLabel(real), { short: 'claude.ai', full: 'claude.ai/oauth/authorize' })
  assert.deepEqual(urlButtonLabel('https://platform.claude.com/code/session_01AbCdEf'), { short: 'platform', full: 'platform.claude.com/code/session_01AbCdEf' })
  assert.deepEqual(urlButtonLabel('https://claude.com/'), { short: 'claude.com', full: 'claude.com' }, '只有網域時不留結尾的斜線')
  assert.equal(urlButtonLabel('https://console.anthropic.com/settings/keys?a=1').short, 'console')
  assert.equal(urlButtonLabel('https://auth.openai.com/log-in').short, 'openai')
  for (const bad of ['', null, undefined, 'not a url']) assert.deepEqual(urlButtonLabel(bad), { short: '', full: '' })
  const long = urlButtonLabel('https://claude.ai/' + 'a'.repeat(200)).full
  assert.equal(long.length, 80); assert.ok(long.endsWith('…'), '太長截斷加刪節號')
  // 簡短網域表和白名單一一對應（白名單新增網域時這裡要跟著補）、彼此不重複
  assert.deepEqual(Object.keys(URL_SHORT).sort(), [...LOGIN_HOSTS].sort())
  assert.equal(new Set(Object.values(URL_SHORT)).size, LOGIN_HOSTS.length)
  for (const s of Object.values(URL_SHORT)) assert.ok(s.length <= 10, s)
  // 字裡沒有「登入」；讀屏說法帶完整網域與路徑
  assert.equal(KEYS_TEXT.openUrl('claude.ai/oauth/authorize'), '開啟網址：claude.ai/oauth/authorize')
  for (const host of LOGIN_HOSTS) { const l = urlButtonLabel(`https://${host}/x`); assert.doesNotMatch(l.short + KEYS_TEXT.openUrl(l.full), /登入/, host) }
  assert.doesNotMatch(KEYS_TEXT.urlMany + KEYS_TEXT.urlListAria(3) + KEYS_TEXT.urlSheetTitle, /登入/)
  const tpl = fs.readFileSync(path.join(root, 'ui/lib/chat/chatpane/template.mjs'), 'utf8') + fs.readFileSync(path.join(root, 'ui/lib/term/term-key-area.mjs'), 'utf8')
  assert.doesNotMatch(tpl, /登入網址/)
})

test('#2737 網址長鈕（第二列左邊四格合併）：沒有網址不出現；一個＝簡短網域直接開；兩個以上＝「多個連結」加個數、按了出清單；超過上限截掉；不合格的不收', () => {
  const U = ['https://claude.ai/oauth/authorize?code=true&state=s', 'https://platform.claude.com/code/session_01AbCdEf', 'https://console.anthropic.com/settings/keys', 'https://claude.com/docs']
  const none = urlRowView([])
  assert.deepEqual(none, { kind: 'none', count: 0, items: [], label: '', short: '', full: '', aria: '' })
  for (const bad of [undefined, null, 'x', 42, {}, [null], [{}], [{ url: '' }]]) assert.equal(urlRowView(bad).kind, 'none', String(bad))
  // 一個：長鈕寫簡短網域；讀屏說法與長按提示是「開啟網址：完整網域加路徑」（問號後面不顯示）
  const one = urlRowView([{ url: U[0] }])
  assert.equal(one.kind, 'one'); assert.equal(one.count, 1)
  assert.equal(one.label, 'claude.ai'); assert.equal(one.short, 'claude.ai'); assert.equal(one.full, 'claude.ai/oauth/authorize')
  assert.equal(one.aria, '開啟網址：claude.ai/oauth/authorize')
  assert.deepEqual(one.items, [{ url: U[0], short: 'claude.ai', full: 'claude.ai/oauth/authorize' }])
  // 兩個以上：字是「多個連結」，個數另外給（畫面畫成數字徽章）；清單每一列帶 full；讀屏說法「開啟連結清單（N 個）」
  for (const n of [2, 3, 4]) {
    const v = urlRowView(U.slice(0, n).map(url => ({ url })))
    assert.equal(v.kind, 'many'); assert.equal(v.count, n); assert.equal(v.items.length, n)
    assert.equal(v.label, '多個連結'); assert.equal(v.aria, `開啟連結清單（${n} 個）`)
    assert.deepEqual(v.items.map(i => i.full), ['claude.ai/oauth/authorize', 'platform.claude.com/code/session_01AbCdEf', 'console.anthropic.com/settings/keys', 'claude.com/docs'].slice(0, n))
    assert.ok(!/\d/.test(v.label), '字裡不寫個數（個數在後面的徽章）')
  }
  // 上限：LOGIN_MAX（8）個，多的截掉
  const ten = Array.from({ length: 10 }, (_, i) => ({ url: `https://claude.ai/code/session_${i}` }))
  assert.equal(urlRowView(ten).count, LOGIN_MAX); assert.equal(urlRowView(ten).items.length, 8)
  assert.equal(urlRowView(ten).aria, '開啟連結清單（8 個）')
  // 不合格的不收（這裡再驗一次，不管上游給了什麼）：不在白名單、http、帶帳密、結尾被截掉標點、重複的
  const dirty = [
    { url: 'https://evil.com/claude.ai' }, { url: 'http://claude.ai/x' }, { url: 'https://u:p@claude.ai/x' }, { url: 'https://sub.claude.ai/x' },
    { url: 'https://claude.ai/x.' }, { url: 'javascript:alert(1)' }, { url: U[1] }, { url: U[1] },
  ]
  const v = urlRowView(dirty)
  assert.equal(v.kind, 'one'); assert.deepEqual(v.items.map(i => i.url), [U[1]])
  assert.equal(urlRowView(U).items.every(i => LOGIN_HOSTS.some(h => i.url.startsWith(`https://${h}/`))), true)
  // 純字串陣列也可以
  assert.equal(urlRowView([U[0], U[1]]).count, 2)
})

test('#2737 網址長鈕的樣板：一顆長鈕（一個網址＝簡短網域＋開新視窗圖示、兩個以上＝多個連結＋數字徽章）；清單用 m.html 現有的 .m-ops 底部抽屜，不新增 class', () => {
  const tpl = fs.readFileSync(path.join(root, 'ui/lib/chat/chatpane/template.mjs'), 'utf8') + fs.readFileSync(path.join(root, 'ui/lib/term/term-key-area.mjs'), 'utf8')
  assert.match(tpl, /<button v-if="urlRow\.kind !== 'none'" type="button" class="m-term-login m-term-sub" :aria-label="urlRow\.aria" :title="urlRow\.aria" @click="onUrlRow"><span>\{\{ urlRow\.label \}\}<\/span><line-icon v-if="urlRow\.kind === 'one'" name="external" :size="18"><\/line-icon><span v-else class="m-term-count">\{\{ urlRow\.count \}\}<\/span><\/button>/)
  assert.ok(hasIcon('external'), '線條圖示表裡有開新視窗圖示')
  assert.doesNotMatch(tpl, /v-for="u in loginUrls"|↗/, '舊的一個網址一格與文字箭頭都拿掉了')
  // 清單抽屜在手機頁（m.html），不在窗格樣板：窗格不放抽屜標記、不自己管開關（返回鍵要靠手機頁的導覽，見 urls-sheet-back-2738.test.mjs）
  assert.doesNotMatch(tpl, /m-ops|urlSheet|pickUrl|closeUrlSheet|urlRow\.items|KEYS_TEXT\.cancel/, '窗格樣板沒有網址清單的抽屜標記、沒有自己的開關')
  const html = fs.readFileSync(path.join(root, 'ui/pages/m/m.html'), 'utf8')
  const i = html.indexOf(`<div class="m-ops" v-if="nav.sheet === 'urls' && urlsSheetView" @click.self="closeUrls">`)
  assert.ok(i > 0, '清單在 m.html，由 nav.sheet === \'urls\' 開著')
  const sheet = html.slice(i, html.indexOf('<!-- 重新登入 Claude 的專屬抽屜', i))   // 到下一個抽屜的註解為止（換行不論 LF 或 CRLF）
  assert.ok(sheet.length > 100, '抽屜標記有取到')
  assert.match(sheet, /<section class="m-ops-panel" data-toast-anchor="sheet" role="dialog" aria-modal="true" :aria-label="URLS_TEXT\.title">/)
  assert.match(sheet, /<h2 class="m-ops-h">\{\{ URLS_TEXT\.title \}\}<\/h2>/)
  assert.match(sheet, /<button v-for="it in urlsSheetView\.items" :key="it\.url" type="button" class="m-ops-item" :title="it\.full" @click="pickUrlsRow\(it\)"><span class="m-opt-t">\{\{ it\.full \}\}<\/span><\/button>/)
  assert.match(sheet, /<button type="button" class="m-btn m-ops-cancel" @click="closeUrls">\{\{ URLS_TEXT\.cancel \}\}<\/button>/)
  // 長相沿用 m.html 現有的 .m-ops：用到的每個 class 都是別的抽屜也在用的現有 class（不新增 class），CSS 裡也都有
  const css = ['base/mobile.css', 'base/style.css'].map(f => fs.readFileSync(path.join(root, 'ui/themes', f), 'utf8')).join('\n')
  const rest = html.replace(sheet, '')
  for (const c of new Set([...sheet.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)))) {
    assert.ok(css.includes(`.${c}`) && rest.includes(c), `清單用的 class「${c}」是專案現有的（不新增 class）`)
  }
  assert.doesNotMatch(css, /\.m-ops[a-z-]*[^{]*urls|urls-sheet|\.m-urls/, '抽屜一條 CSS 都沒新增')
  assert.equal(KEYS_TEXT.urlSheetTitle, '要開哪個連結？')
  assert.equal(KEYS_TEXT.cancel, undefined, '「取消」不再自己寫一份')
  assert.equal(URLS_TEXT.cancel, CONFIRM_NO_DEFAULT, '抽屜的取消用共用的 CONFIRM_NO_DEFAULT'); assert.equal(URLS_TEXT.cancel, '取消'); assert.equal(URLS_TEXT.title, KEYS_TEXT.urlSheetTitle)
  // 窗格這一端：一個網址直接開、兩個以上只告訴外面（'urls-open'）、不自己開清單；清單內容（urlRow）與 openLogin 從 setup 回傳給手機頁
  const pc = jsSource('ui/lib/chat/chatpane/pane-compose.mjs')
  assert.match(pc, /const urlRow = computed\(\(\) => urlRowView\(numberKeyList\.value\.length \? \[\] : findLoginUrls\(screenPlain\.value\)\)\)/)
  assert.match(pc, /if \(row\.kind === 'one'\) openLogin\(row\.items\[0\]\)\s*else if \(row\.kind === 'many'\) emit\('urls-open'\)/)
  assert.doesNotMatch(pc, /urlSheetOpen|closeUrlSheet|onUrlSheetKey|addEventListener\('keydown'/, '窗格不再有自己的清單開關與 Esc 監聽')
  assert.match(pc, /const openLogin = u => \{ if \(findLoginUrls\(u\?\.url\)\.length\) openLink\(u\.url\)/, '打開前再用 findLoginUrls 驗一次')
  const cpane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.match(cpane, /emits: \[[^\]]*'usage-open', 'urls-open'/)
  // 窗格從 setup 回傳 urlRow 與 openLogin（手機頁用 chatPaneEl.value?.urlRow 讀）：compose 的回傳、chatpane.mjs 的解構與 setup 回傳，共三處
  assert.equal((cpane.match(/numberKeyList, urlRow, onUrlRow, (copyNote, copyScreen, )?openLogin/g) ?? []).length, 3)
  assert.match(html, /@usage-open="openUsage" @urls-open="openUrls"/, '手機頁接 urls-open')
})

test('#2738 複製畫面文字：圖示加「複製」兩字；aria-label 與長按提示都是「複製畫面文字」，結果提示走原本的 copyNote', () => {
  assert.equal(KEYS_TEXT.copy, '複製畫面文字'); assert.equal(KEYS_TEXT.copyLabel, '複製')
  const tpl = fs.readFileSync(path.join(root, 'ui/lib/chat/chatpane/template.mjs'), 'utf8') + fs.readFileSync(path.join(root, 'ui/lib/term/term-key-area.mjs'), 'utf8')
  // 鈕裡面是線條圖示 copy 加看得見的字（字寫在 KEYS_TEXT.copyLabel），讀屏說法與長按提示仍是完整的「複製畫面文字」
  assert.match(tpl, /<button type="button" class="m-term-copy" :aria-label="KEYS_TEXT\.copy" :title="KEYS_TEXT\.copy" @click="copyScreen"><line-icon name="copy" :size="22"><\/line-icon>\{\{ KEYS_TEXT\.copyLabel \}\}<\/button>/)
  assert.ok(hasIcon('copy'), '線條圖示表裡有複製圖示')
  // 復古外觀的 style.css 把 .lic 一律藏起來：複製鈕與網址長鈕在三種外觀都要看得到圖示，所以 mobile.css 單獨顯示它們
  const css = fs.readFileSync(path.join(root, 'ui/themes/base/mobile.css'), 'utf8').replace(/\r\n/g, '\n')
  assert.ok(css.split('\n').some(l => l === '.m-chat .m-term-copy .lic,.m-chat .m-term-login .lic{display:inline-block;flex:none}'))
  assert.match(tpl, /<span class="m-term-copied" role="status" v-if="copyNote">\{\{ copyNote \}\}<\/span>/)
  assert.match(KEYS_TEXT.copied, /已複製/); assert.match(KEYS_TEXT.copyFailed, /複製沒有成功/)
})

test('#2738 按鍵區是六欄：複製跨兩欄（有第二列時跨兩列）、第二列四格從左邊起，每格至少 40px，沒有寫死的藍色', () => {
  const css = fs.readFileSync(path.join(root, 'ui/themes/base/mobile.css'), 'utf8').replace(/\r\n/g, '\n')
  const rule = sel => css.split('\n').find(l => l.startsWith(sel + '{'))
  assert.match(rule('.m-chat .m-term-keys'), /display:grid;grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/, '六欄的格子')
  assert.doesNotMatch(rule('.m-chat .m-term-keys'), /flex-wrap|row-gap|gap:\d+px \d+px/, '列距不用 gap（沒有第二列時整塊只能有一列高）')
  assert.match(rule('.m-chat .m-term-copy,.m-chat .m-term-copied'), /grid-column:5 \/ span 2;grid-row:1 \/ span 2/, '複製固定在右邊兩欄、占兩列（沒有第二列時第二列高度是 0）')
  assert.match(rule('.m-chat .m-term-sub'), /grid-row:2/, '第二列的格子放在第二列')
  assert.match(rule('.m-chat .m-term-key'), /min-height:40px/)
  assert.match(rule('.m-chat .m-term-copy,.m-chat .m-term-login'), /min-height:40px/, '手機最小觸控 40px（畫面規範 2-2）')
  assert.doesNotMatch(css, /#1a5fb4|#9bb8e0/i, '網址按鈕不另上自己的顏色')
  assert.doesNotMatch(css, /\.m-term-keyrow|\.m-term-tools/, '舊的兩排版面（keyrow、tools）已拿掉')
  // 網址長鈕＝第二列左邊四格合併；邊框、底色、顏色、字級都跟複製按鈕同一條規則（一個字不另外縮小：一個網址時寫簡短網域放得下四格）
  assert.equal(rule('.m-chat .m-term-login'), '.m-chat .m-term-login{grid-column:1 / span 4;justify-content:space-between;padding:0 12px}', '網址長鈕單獨的規則：跨四欄、字靠左與圖示或個數靠最右邊（兩端對齊）、左右內距 12px')
  // 個數（兩個以上網址時）：小圓框數字，框用全站的 --line、字繼承前景色；不另設底色與字色（全站 .unread 是提示類 class，守門測試不准增加用處，所以不用它）
  const count = rule('.m-chat .m-term-count')
  assert.match(count, /border:1px solid var\(--line,#c9d1dc\)/)
  assert.doesNotMatch(count, /background|[^-]color:/, '個數不另上底色與字色')
  assert.match(count, /min-width:20px;height:20px/)
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'ui/lib/chat/chatpane/template.mjs'), 'utf8'), /m-term-login[^]*class="unread"/, '網址長鈕不用 .unread（提示類 class，用處不准增加）')
  assert.match(rule('.m-chat .m-term-copy,.m-chat .m-term-login'), /font-size:13px/, '複製與網址長鈕字級 13px')
  assert.doesNotMatch(css, /\.m-term-login\{padding:0 1px;font-size:10px\}/, '舊的每個網址一格的 10px 小字規則已拿掉')
  assert.match(css, /\.m-chat \.m-term-login>span:first-child\{min-width:0;overflow:hidden;text-overflow:ellipsis\}/, '長鈕的字太長時尾端省略號（數字徽章與圖示不被擠掉）')
})

test('那台回報拿掉按鍵的次數：變大才算', () => {
  assert.equal(droppedGrew(0, 1), true)
  assert.equal(droppedGrew(1, 1), false)
  assert.equal(droppedGrew(1, 2), true)
  assert.equal(droppedGrew(2, undefined), false)
  assert.equal(droppedGrew(0, null), false)
  assert.ok(KEYS_TEXT.dropped.includes('沒有送出'))
})

test('守門：按鍵列只走打字的同一條路（remoteInputApi.send 經 RemoteInput.send），不另開入口', () => {
  const chat = jsSource('ui/lib/chat/chatpane.mjs')
  const press = chat.split('const pressKey = k => {')[1].split('\n    }\n')[0]
  assert.match(press, /rinEl\.value\?\.sendKey\?\.\(k\.seq\)/)
  assert.doesNotMatch(press, /invoke|api\.send/, '不直接呼叫後端')
  const rin = fs.readFileSync(path.join(root, 'ui/lib/term/term-remote-input.mjs'), 'utf8').replace(/\r\n/g, '\n')
  const sk = rin.split('const sendKey = seq => {')[1].split('\n    }\n')[0]
  assert.match(sk, /chainKey\(seq\)/, '按鍵串成一條送')
  assert.doesNotMatch(sk, /void send\(/, '不直接連發')
  // 登入網址只用 open_link 開，開之前再比一次網域
  const open = chat.split('const openLogin = u => {')[1].split('\n')[0]
  assert.match(open, /findLoginUrls\(u\?\.url\)\.length/)
  assert.match(open, /openLink\(u\.url\)/)   // 開連結只走出口的 openLink（#2106）
  assert.match(fs.readFileSync(path.join(root, 'ui/lib/core/tauri.mjs'), 'utf8'), /openLink = url => .*invoke\('open_link', \{ url \}\)/)
})

test('按鍵串成一條：前一顆確認回來才送下一顆，順序不看誰先回（#1561 必修①）', async () => {
  const { createKeyChain } = await import('../../ui/lib/term/term-keys.mjs')
  const started = [], done = []
  // 第一顆回得最慢、第二顆最快：還是要照按的順序一顆一顆送
  const delays = { down: 40, enter: 1, one: 5 }
  const chain = createKeyChain(seq => { started.push(seq); return new Promise(r => setTimeout(() => { done.push(seq); r(true) }, delays[seq])) })
  chain.push('down'); chain.push('enter')
  await chain.push('one')
  assert.deepEqual(started, ['down', 'enter', 'one'])
  assert.deepEqual(done, ['down', 'enter', 'one'], '前一顆沒回來，下一顆不會開始')
})

test('按鍵串成一條：有一顆沒送出（或出錯），後面排著的都不送；之後新按的照常', async () => {
  const { createKeyChain } = await import('../../ui/lib/term/term-keys.mjs')
  const sent = []
  const chain = createKeyChain(async seq => { sent.push(seq); if (seq === 'bad') return false; if (seq === 'boom') throw new Error('x'); return true })
  chain.push('a'); chain.push('bad'); chain.push('enter')
  await chain.push('more')
  assert.deepEqual(sent, ['a', 'bad'], '「bad」沒送出：後面的 Enter 不送')
  await chain.push('next')
  assert.deepEqual(sent, ['a', 'bad', 'next'], '失敗之後新按的照常送')
  chain.push('boom'); await chain.push('after')
  assert.deepEqual(sent, ['a', 'bad', 'next', 'boom'], '丟錯也算沒送出')
})

test('按鍵串成一條：結束打字時排著還沒送的作廢', async () => {
  const { createKeyChain } = await import('../../ui/lib/term/term-keys.mjs')
  const sent = []
  let release
  const chain = createKeyChain(seq => { sent.push(seq); return seq === 'slow' ? new Promise(r => { release = r }) : Promise.resolve(true) })
  chain.push('slow'); const last = chain.push('enter')
  await new Promise(r => setTimeout(r, 5))
  chain.cancel(); release(true)
  await last
  assert.deepEqual(sent, ['slow'])
})

// #1696：Claude Code 新版的顏色寫法是冒號子參數（38:2::r:g:b，中間空一格色彩空間）；畫面文字不能把序列殘字印出來
const CC = [
  '\x1b[38:2::153:153:153m╭──────────────╮\x1b[39m',
  '\x1b[38:2::255:255:255m\x1b[48:2::55:55:55m 你好 \x1b[39m\x1b[49m\x1b(B\x1b[0;1m粗\x1b[0m',
  '\x1b[38:2:215:119:87m\x1b[58:2::255:0:0m\x1b[4:3m底線\x1b[59m\x1b[24m\x1b[B\x1b[0;1m完',
].join('\n')
test('畫面文字去掉跳脫序列（冒號全彩 38／48／58、分號、字元集、OSC），不留序列的殘字', () => {
  const plain = stripAnsi(CC)
  assert.equal(plain, ['╭──────────────╮', ' 你好 粗', '底線完'].join('\n'))
  assert.doesNotMatch(plain, /\[|\x1b|38:2|0;1m|\(B/)
  assert.equal(stripAnsi('a\x1b[1;38;2;1;2;3mb\x1b[39mc'), 'abc', '分號寫法照舊')
  assert.equal(stripAnsi('\x1b]8;;https://claude.ai/x\x07連結\x1b]8;;\x07'), '連結', 'OSC 8')
  assert.equal(stripAnsi('x\x1b'), 'x', '落單的 ESC 也拿掉')
  assert.equal(stripAnsi(null), '')
})

test('帶顏色的畫面接折行：序列不算字寬、不印殘字；登入網址照樣找得到', () => {
  const url = 'https://claude.ai/oauth/authorize?code=true&client_id=abc'
  const c = t => '\x1b[38:2::153:153:153m' + t + '\x1b[39m'
  const rows = [c(url.slice(0, 30)), c(url.slice(30)), c('下一行')]
  const out = joinWrapped(rows.join('\r\n'), 30)
  assert.equal(out, url + '\n下一行')
  assert.deepEqual(findLoginUrls(out).map(x => x.url), [url])
})

// ---- #2738 編號選項偵測：測資用 src-tauri/tests/fixtures 的真畫面（Rust 端判斷選單用的同一批） ----
const fixture = f => fs.readFileSync(path.join(root, 'src-tauri', 'tests', 'fixtures', ...f.split('/')), 'utf8')
const shown = f => findNumberedOptions(fixture(f)).map(o => o.n + '.' + o.label)

test('#2738 編號選項：真的授權、額度、提問、登入方式選單，認出整組編號與文字', () => {
  assert.deepEqual(shown('term-screens/claude-permission-bash.txt'), [
    '1.Yes', '2.Yes, and always allow access to C:\\Users\\<user>\\AppData\\Local\\Temp\\c1trust from this project',
    '3.Yes, and switch to auto mode · auto mode handles these prompts for you', '4.No'])
  assert.deepEqual(shown('term-screens/claude-permission-write.txt'), [
    '1.Yes', '2.Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)', '3.No'])
  assert.deepEqual(shown('term-screens/claude-permission-webfetch.txt').length, 3)
  assert.equal(shown('term-screens/claude-permission-long-bash.txt').length, 4, '長指令的授權框：頁尾後面沒有換行也行')
  assert.deepEqual(shown('term-screens/claude-permission-scrolled-more-lines.txt'), ['1.Yes', '2.No'], '底下有「↑ 10 more lines」、頁尾與帶視窗名的分隔線')
  assert.deepEqual(shown('term-screens/claude-limit-menu.real.txt'), ['1.Stop and wait for limit to reset', '2.Wait here, then continue automatically at Nov 16, 12am', '3.Switch to usage credits'])
  assert.deepEqual(shown('term-screens/claude-permission-tab-footer.txt'), ['1.Yes', '2.No'], '#3279 頁尾以「Tab to amend」開頭、不縮排')
  assert.equal(shown('term-screens/claude-login-method.txt').length, 3, '選登入方式：沒有頁尾也認得')
  assert.deepEqual(shown('term-screens/claude-ask-user-question.txt'), ['1.紅色', '2.藍色', '3.Type something.', '4.Chat about this'], '選項下面有說明、第三與第四項中間隔著分隔線')
  assert.equal(shown('term-screens/claude-plan-approval.txt').length, 3, '計畫確認：頁尾是 ctrl+g、第三項下面有一行說明')
  // 合成的畫面（不是真畫面，字取自執行檔）：付費選項排在前面、已設好自動繼續、略過權限警告
  assert.equal(shown('term-screens/claude-limit-menu-paid-first.synthetic.txt').length, 4)
  assert.equal(shown('term-screens/claude-limit-menu-auto-armed.synthetic.txt').length, 3)
  assert.deepEqual(shown('term-screens/claude-bypass-warning.synthetic.txt'), ['1.No, exit', '2.Yes, I accept'])
})

test('#3412 編號選項：折到下一列的選項接回同一項，選項下面的說明、頁尾、別項不併進來', () => {
  const bash = fixture('term-screens/claude-permission-bash.txt')
  const [, second] = findNumberedOptions(bash)
  assert.equal(second.label, 'Yes, and always allow access to C:\\Users\\<user>\\AppData\\Local\\Temp\\c1trust from this project')
  assert.ok(!findNumberedOptions(bash)[2].label.includes('Esc to cancel'), '第三項不吃到頁尾')
  assert.equal(findNumberedOptions(bash.replace('      C:\\Users', '  C:\\Users'))[1].label, 'Yes, and always allow access to', '縮得比選項文字還少的列不是折行')
  const ruled = fixture('term-screens/claude-permission-write.txt').replace('   3. No', '─'.repeat(40) + '\n      stray note\n   3. No')
  assert.equal(findNumberedOptions(ruled)[1].label.includes('stray'), false, '分隔線底下的字不併進分隔線上面的選項')
  assert.deepEqual(shown('term-screens/claude-ask-user-question.txt'), ['1.紅色', '2.藍色', '3.Type something.', '4.Chat about this'], '選項下面帶說明的選單（頁尾是 Enter to select）不併')
  assert.deepEqual(shown('term-screens/claude-plan-approval.txt').slice(2), ['3.Tell Claude what to change'], '第三項下面的說明不併進來')
  assert.deepEqual(shown('term-screens/claude-limit-menu.real.txt'), ['1.Stop and wait for limit to reset', '2.Wait here, then continue automatically at Nov 16, 12am', '3.Switch to usage credits'])
  assert.deepEqual(shown('term-screens/claude-permission-tab-footer.txt'), ['1.Yes', '2.No'])
})

test('#3412 編號選項：接回折行時換行與多餘空白收成一個空格', () => {
  const bash = fixture('term-screens/claude-permission-bash.txt').replace('always allow access to', 'always   allow   access to  ')
  assert.equal(findNumberedOptions(bash)[1].label, 'Yes, and always allow access to C:\\Users\\<user>\\AppData\\Local\\Temp\\c1trust from this project')
  assert.ok(!/\s{2}|\n/.test(findNumberedOptions(fixture('term-screens/claude-permission-write.txt'))[1].label))
})

test('#3412 編號選項：折成三列的選項全部接回，標籤、標題、無障礙文字是完整一句', () => {
  const bash = fixture('term-screens/claude-permission-bash.txt').replace(
    '      C:\\Users\\<user>\\AppData\\Local\\Temp\\c1trust from this project',
    '      C:\\Users\\<user>\\AppData\\Local\\Temp\\c1trust   \n      from this    \n      project')
  const full = 'Yes, and always allow access to C:\\Users\\<user>\\AppData\\Local\\Temp\\c1trust from this project'
  const options = findNumberedOptions(bash)
  assert.equal(options.length, 4)
  assert.equal(options[1].label, full)
  const key = numberKeys(options)[1]
  assert.deepEqual([key.label, key.title, key.aria], ['2 ' + full, '2. ' + full, '按 2：' + full])
  assert.equal(options[2].label, 'Yes, and switch to auto mode · auto mode handles these prompts for you')
})

test('#3412 數字鈕：標籤、標題、無障礙文字都用接回後的完整選項文字', () => {
  const key = numberKeys(findNumberedOptions(fixture('term-screens/claude-permission-bash.txt')))[1]
  const full = 'Yes, and always allow access to C:\\Users\\<user>\\AppData\\Local\\Temp\\c1trust from this project'
  assert.deepEqual([key.label, key.title, key.aria], ['2 ' + full, '2. ' + full, '按 2：' + full])
})

test('#2738 編號選項：一般畫面（閒置、執行中、回答裡的編號清單、貼在回答裡的選單字樣、沒有編號的選單）一律不出數字鈕', () => {
  for (const f of [
    'term-screens/claude-idle-after-reply.txt', 'term-screens/claude-idle-auto-mode.txt', 'term-screens/claude-idle-manual-mode.txt', 'term-screens/claude-running.txt',
    'term-screens/claude-1799-reply-list-table-idle.synthetic.txt', 'term-screens/claude-1799-reply-list-table-no-input.synthetic.txt', 'term-screens/claude-1799-echo-numbered-no-input.synthetic.txt',
    'term-screens/claude-lookalike-model-text.txt', 'term-screens/claude-lookalike-tool-output.txt',
    'term-screens/claude-trust-folder.txt', 'term-screens/claude-trust-folder-yes-selected.txt', 'term-screens/claude-firstrun-theme.txt',
    'term-screens/claude-usage-limit.synthetic.txt', 'term-screens/claude-login-expired.synthetic.txt', 'term-screens/claude-limit-weekly.real.txt', 'term-screens/claude-limit-weekly-subagents.synthetic.txt',
    'trust-negative/claude-blank.txt', 'trust-negative/claude-input-has-text.txt', 'trust-negative/claude-welcome-empty-input.txt', 'trust-negative/claude-trust-options-quoted-in-reply.txt',
    'trust-negative/claude-safety-check-three-options.txt', 'held-message/claude-held-message.txt', 'term-screens/pi-trust-folder.txt', 'term-screens/pi-idle.txt', 'term-screens/pi-error-401-invalid-key.txt',
  ]) assert.deepEqual(shown(f), [], f)
  assert.deepEqual(findNumberedOptions(''), []); assert.deepEqual(findNumberedOptions(null), []); assert.deepEqual(findNumberedOptions('一般的訊息'), [])
})

test('#2738 編號選項：已知會漏判的真畫面（選單底下還有輸入框）不出數字鈕，輸入框打數字照舊能用', () => {
  // Rust 端同樣把「底部有輸入框或狀態列」的畫面當成不是在等人選（claude_screen.rs input_box_at_bottom）
  assert.deepEqual(shown('term-screens/claude-auto-mode-teach.txt'), [])
})

test('#2738 編號選項：折行接回後照樣認得；窄畫面縮排不影響；選單後面又有東西就不算', () => {
  const bash = fixture('term-screens/claude-permission-bash.txt')
  assert.equal(findNumberedOptions(joinWrapped(bash, 80)).length, 4)
  assert.equal(findNumberedOptions(bash.split('\n').map(r => '  ' + r).join('\n')).length, 4, '整個畫面多縮排兩格')
  assert.deepEqual(findNumberedOptions(bash + '\n❯ hello'), [], '後面又有輸入框＝已經不是選單')
  assert.deepEqual(findNumberedOptions(bash + '\n● 好的'), [], '後面接了回答')
  assert.deepEqual(findNumberedOptions(bash + '\n  auto mode on (shift+tab to cycle)'), [], '後面有狀態列')
})

test('#2738 編號選項（人工造的邊界，不是真畫面，沒有真畫面可對）：只有一項、編號不從 1 起、不連續、兩個游標、日期與版本號、輸入框裡打的清單', () => {
  const menu = (...rows) => ['Do you want to proceed?', ...rows, '', 'Esc to cancel · Tab to amend'].join('\n')
  assert.deepEqual(findNumberedOptions(menu('❯ 1. Yes')), [], '只有「1.」一項')
  assert.deepEqual(findNumberedOptions(menu('❯ 2. Yes', '  3. No')), [], '編號不從 1 開始（上面被捲出畫面）')
  assert.deepEqual(findNumberedOptions(menu('❯ 1. Yes', '  3. No')), [], '編號不連續')
  assert.deepEqual(findNumberedOptions(menu('❯ 1. Yes', '❯ 2. No')), [], '兩個游標')
  assert.deepEqual(findNumberedOptions(menu('  1. Yes', '  2. No')), [], '沒有游標＝回答裡的編號清單')
  assert.deepEqual(findNumberedOptions(menu('❯ 2026. 12. 6 發版', '  2027. 1. 3 再發')), [], '日期開頭（四位數）不是編號')
  assert.deepEqual(findNumberedOptions(menu('❯ 1.2.3 版', '  2.0.1 版')), [], '版本號（點後面沒有空白）不是編號')
  assert.deepEqual(findNumberedOptions(['────────────────', '❯ 1. 先A', '  2. 再B', '────────────────', '  ? for shortcuts'].join('\n')), [], '輸入框裡打的清單：底下有狀態列')
  assert.deepEqual(findNumberedOptions(['────────────────', '❯ 1. 先A', '  2. 再B', '', 'Esc to cancel'].join('\n')), [], '游標列正上方是分隔線＝輸入框')
  assert.deepEqual(findNumberedOptions(['● 回答', '❯ 1. 先A', '  2. 再B', '  ? for shortcuts'].join('\n')), [], '底下有狀態列＝還有輸入框，不是在等人選')
  assert.equal(findNumberedOptions(menu(...Array.from({ length: 9 }, (_, i) => `${i === 0 ? '❯' : ' '} ${i + 1}. 項目${i + 1}`))).length, 9)
  assert.deepEqual(findNumberedOptions(menu(...Array.from({ length: 10 }, (_, i) => `${i === 0 ? '❯' : ' '} ${i + 1}. 項目${i + 1}`))), [], '超過九項不是認得的選單')
})

test('#2738 數字鈕：最多取前四個，送出的按鍵就是數字本身，形狀和固定鍵一樣，pressKey 直接可用', () => {
  const six = Array.from({ length: 6 }, (_, i) => ({ n: i + 1, label: 'x' + i }))
  assert.deepEqual(numberKeys(six).map(k => k.label), ['1 x0', '2 x1', '3 x2', '4 x3'])
  assert.deepEqual(numberKeys(six).map(k => k.seq), ['1', '2', '3', '4'])
  assert.deepEqual(numberKeys(six)[1], { id: '2', label: '2 x1', seq: '2', aria: '按 2：x1', title: '2. x1', span: 1 })
  assert.deepEqual(numberKeys(findNumberedOptions(fixture('term-screens/claude-permission-webfetch.txt'))).map(k => k.seq), ['1', '2', '3'])
  assert.deepEqual(numberKeys([]), []); assert.deepEqual(numberKeys(null), [])
})

test('#3281 數字鈕鈕面寫選項本身的文字，送出的鍵還是數字；長選項全文在 title 與 aria-label', () => {
  const yesNo = numberKeys(findNumberedOptions(fixture('term-screens/claude-permission-tab-footer.txt')))
  assert.deepEqual(yesNo.map(k => k.label), ['1 Yes', '2 No'])
  assert.deepEqual(yesNo.map(k => k.seq), ['1', '2'])
  assert.deepEqual(yesNo.map(k => k.aria), ['按 1：Yes', '按 2：No'])
  const bash = numberKeys(findNumberedOptions(fixture('term-screens/claude-permission-bash.txt')))
  assert.equal(bash[2].label, '3 Yes, and switch to auto mode · auto mode handles these prompts for you')
  assert.equal(bash[2].title, '3. Yes, and switch to auto mode · auto mode handles these prompts for you')
  assert.ok(bash[2].aria.includes('Yes, and switch to auto mode'))
  assert.deepEqual(numberKeys(findNumberedOptions(fixture('term-screens/claude-ask-user-question.txt'))).map(k => k.label).slice(0, 2), ['1 紅色', '2 藍色'])
})

test('#3281 四選項權限框：第 2、3 顆都以「Yes, 」開頭，鈕面互不相同且都以各自編號開頭', () => {
  const bash = numberKeys(findNumberedOptions(fixture('term-screens/claude-permission-bash.txt')))
  assert.equal(bash.length, 4)
  assert.ok(bash[1].label.includes('Yes, ') && bash[2].label.includes('Yes, '), '前提：第 2、3 顆文字都含 Yes, ')
  assert.equal(new Set(bash.map(k => k.label)).size, 4)
  bash.forEach((k, i) => assert.ok(k.label.startsWith(String(i + 1) + ' '), '第 ' + (i + 1) + ' 顆鈕面要以編號開頭：' + k.label))})

test('#3281 數字鈕的畫面：鈕面用選項文字、帶 title，樣式截斷長字（手機與電腦窄版同一份）', () => {
  const tpl = jsSource('ui/lib/chat/chatpane/template.mjs') + jsSource('ui/lib/term/term-key-area.mjs')
  assert.match(tpl, /v-for="k in numberKeyList"[^>]*:title="k\.title"[^>]*>\{\{ k\.label \}\}<\/button>/)
  const css = fs.readFileSync(path.join(root, 'ui', 'themes', 'base', 'mobile.css'), 'utf8')
  const rule = css.split('\n').find(l => l.startsWith('.m-chat .m-term-key{'))
  assert.ok(rule && rule.includes('text-overflow:ellipsis') && rule.includes('white-space:nowrap') && rule.includes('overflow:hidden'), '按鍵樣式要能截斷長字')
})

test('#2738 第二列：數字與網址同時在畫面上時數字優先、網址不放；沒有編號選項才放網址；兩種都沒有就沒有第二列', () => {
  const cp = jsSource('ui/lib/chat/chatpane/pane-compose.mjs')
  assert.match(cp, /const numberKeyList = computed\(\(\) => numberKeys\(findNumberedOptions\(screenPlain\.value\)\)\)/)
  assert.match(cp, /const urlRow = computed\(\(\) => urlRowView\(numberKeyList\.value\.length \? \[\] : findLoginUrls\(screenPlain\.value\)\)\)/)
  // 真的授權畫面（讀網頁）：要抓的網址換成官方網域，同時有網址與編號選項
  const fetchScreen = fixture('term-screens/claude-permission-webfetch.txt').replace(/example\.com/g, 'claude.ai')
  assert.ok(findLoginUrls(fetchScreen).length >= 1, '前提：畫面上有可開的網址（那個畫面把網址寫了兩次：工具呼叫列與詢問內文）')
  assert.equal(numberKeys(findNumberedOptions(fetchScreen)).length, 3, '前提：也有三個編號選項')
})

test('#3394 數字鈕依個數放寬：兩個各佔三格、三個各佔兩格、四個一格，用真的畫面算', () => {
  const spans = name => numberKeys(findNumberedOptions(fixture('term-screens/' + name))).map(k => k.span)
  assert.deepEqual(spans('claude-permission-tab-footer.txt'), [3, 3])
  assert.deepEqual(spans('claude-permission-webfetch.txt'), [2, 2, 2])
  assert.deepEqual(spans('claude-permission-bash.txt'), [1, 1, 1, 1])
  assert.deepEqual(spans('claude-limit-menu.real.txt'), [2, 2, 2])
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(numberKeySpan), [1, 1, 3, 2, 1, 1, 1])
  const six = Array.from({ length: 6 }, (_, i) => ({ n: i + 1, label: 'x' + i }))
  assert.deepEqual(numberKeys(six).map(k => k.span), [1, 1, 1, 1], '超過四個只取前四個，寬度也照取到的四個算')
  for (const name of ['claude-permission-tab-footer.txt', 'claude-permission-webfetch.txt', 'claude-permission-bash.txt', 'claude-limit-menu.real.txt']) {
    const keys = numberKeys(findNumberedOptions(fixture('term-screens/' + name)))
    const cells = keys.reduce((n, k) => n + k.span, 0)
    assert.ok(cells === 6 || keys.length === 4, name + '：兩、三個選項要剛好排滿六格，實際 ' + cells)
  }
})

test('#3394 數字鈕的畫面：每顆帶佔幾格、按鍵區帶放寬記號，樣式只在按鍵區底下，複製鈕讓出第二列（手機與電腦窄版同一份）', () => {
  const tpl = jsSource('ui/lib/chat/chatpane/template.mjs') + jsSource('ui/lib/term/term-key-area.mjs')
  assert.match(tpl, /v-for="k in numberKeyList"[^>]*:style="\{ '--span': k\.span \}"/)
  assert.match(tpl, /class="m-term-keys" :class="\{ 'is-wide-sub': numberKeyList\.some\(k => k\.span > 1\) \}"/)
  const css = fs.readFileSync(path.join(root, 'ui', 'themes', 'base', 'mobile.css'), 'utf8').split('\n')
  assert.ok(css.some(l => l.startsWith('.m-chat .m-term-sub{') && l.includes('grid-column:span var(--span,1)')), '第二列的格子依 --span 佔欄')
  assert.ok(css.some(l => l.startsWith('.m-chat .m-term-keys.is-wide-sub .m-term-copy,') && l.includes('grid-row:1}')), '放寬時複製鈕只佔第一列')
  assert.equal(css.filter(l => /(^|,)\s*\.is-wide-sub/.test(l)).length, 0, '放寬記號的樣式不能是沒有範圍的選擇器')
})
