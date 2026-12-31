import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { jsSource } from '../helpers/js-module.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8')
const core = () => jsSource('ui/pages/list/core-roster.mjs')
const voice = () => read('pages/list/use-devices-voice.mjs')
const html = () => read('pages/list/list.html')

test('核心：內頁狀態、記錄、popstate 交給 createNarrowFourth，用名單頁同一個窄版判斷', () => {
  const src = core()
  assert.match(src, /export const narrowFourthSt = reactive\(narrowFourthState\(\)\)/)
  assert.match(src, /export const narrowFourth = createNarrowFourth\(\{[\s\S]*?history: window\.history,[\s\S]*?st: narrowFourthSt,[\s\S]*?isNarrow: \(\) => narrowNow\(\)\.narrow,[\s\S]*?column: \(\) => narrowNow\(\)\.column,[\s\S]*?showList: \(\) => \{ pane\.showList = true \},/)
  assert.match(src, /narrowFourth\.onPop\(e\.state\)/, 'popstate 要交給內頁，不然系統返回退不掉內頁')
})

test('分頁列：第 4 格的字與亮的那一格、點它都走內頁接縫', () => {
  const v = voice()
  assert.match(v, /const fourthViewing = computed\(\(\) => narrowFourthSt\.viewing && paneOnly\.value === 'list'\)/)
  assert.match(v, /const fourthLabel = computed\(\(\) => \(paneOnly\.value === '' \? null : narrowFourthLabel\(narrowFourthSt\.fourth, narrowSetSt\)\)\)/, '並排時第 4 格仍是通知')
  assert.match(v, /const topShown = computed\(\(\) => \(chatTab\.showing\(\) \? 'chats' : fourthViewing\.value \? FOURTH_SLOT : topOf\(tab\.value\)\)\)/)
  assert.match(v, /if \(key === FOURTH_SLOT && narrowFourth\.holds\(\)\) \{/, '第 4 格現在是內頁時，點它是切回內頁')
  assert.match(v, /narrowFourth\.resume/)
  const h = html()
  assert.match(h, /\{ on: topShown === t\.key \}/)
  assert.match(h, /\{\{ t\.key === 'notice' && fourthLabel \? fourthLabel : t\.label \}\}/, '第 4 格的分頁字換成內頁標題')
  assert.ok(!/\{ on: top === t\.key \}/.test(h), '亮哪一格要看 topShown，不是 top（內頁開著時第 4 格亮）')
})

test('計時與通知：3 分鐘收起、有新通知讓回、程式直接換分頁要先退掉內頁', () => {
  const v = voice()
  assert.match(v, /setInterval\(\(\) => narrowFourth\.check\(\), FOURTH_CHECK_MS\)/)
  assert.match(v, /const fourthVisible = \(\) => \{ if \(document\.visibilityState === 'visible'\) \{ perf\.foreground\(\); narrowFourth\.check\(\) \} \}/, '回到前景要量畫出時間、也要檢查一次')
  assert.match(v, /document\.addEventListener\('visibilitychange', fourthVisible\)/)
  assert.match(v, /document\.removeEventListener\('visibilitychange', fourthVisible\)/, '離開頁面要拆掉監聽')
  assert.match(v, /watch\(tab, \(t, before\) => \{[\s\S]*?if \(narrowFourthSt\.viewing\) narrowFourth\.leave\(/)
})

test('內頁位置：只有一處，蓋在名單欄內容區上，返回箭頭走 fourthBack，內容掛在 .nf-body', () => {
  const h = html()
  assert.equal(h.split('class="nf-host"').length - 1, 1, '內頁位置只能有一個')
  const host = h.slice(h.indexOf('<section class="nf-host"'), h.indexOf('</section>', h.indexOf('<section class="nf-host"')))
  assert.match(host, /v-if="fourthViewing"/)
  assert.match(host, /<asn-phone-head v-if="fourthHead" chat back @back="fourthBack"><asn-page-head :head="fourthHead"><\/asn-page-head><\/asn-phone-head>/)
  assert.match(host, /<asn-phone-head v-else chat back :title="fourthTitle"[^>]*@back="fourthBack"><\/asn-phone-head>/)
  assert.match(host, /<div class="nf-body m-sheet-body"[^>]*>[\s\S]*?<settings-panel v-if="narrowSet\.panel"/, '設定內頁掛共用的設定面板')
  assert.ok(!/class="nf-title"|class="pane-back"|class="nf-back"/.test(host), '標題在頁頭與第 4 格、返回只有左上箭頭，不另開返回列')
  assert.match(h, /<section class="nsw-pg" data-page="notice"[\s\S]*?<section class="nf-host" v-if="fourthViewing"/, '內頁在第四格，滑過去才看得到')
  assert.match(h, /<template v-if="paneOnly !== '' \|\| isDevice">/, '夥伴名單在第一格，窄版常駐')
  assert.match(h, /<div class="body" :class="\{ 'nf-on': fourthViewing \}">/, '內頁開著時 .body 掛 nf-on，設備頁籤欄靠它藏起來')
  assert.match(read('parts/style-shell.css'), /\.body\.nf-on > \.rail\{display:none\}/)
  assert.match(jsSource('ui/pages/list/list.js'), /fourthViewing, fourthLabel, topShown, fourthPage, fourthBack, narrowFourth,/, '要交給範本')
})

test('樣式：內頁位置的 CSS 在 style-shell.css，返回箭頭是手機頁頭的 48px 按鈕', () => {
  const css = read('parts/style-shell.css')
  assert.doesNotMatch(css, /\.nf-back\{|\.nf-head\{/, '舊的內頁頁頭樣式要收掉')
  assert.match(read('themes/base/mobile.css'), /\.m-icon-btn\{[^}]*width:48px;height:48px/)
  assert.match(css, /\.nf-host\{flex:1;min-height:0;display:flex;flex-direction:column/)
})

test('進對話與內頁互斥：進對話前先收內頁、收不掉（正在退記錄）就等退完再進，不丟掉這一次', () => {
  const src = core()
  assert.match(src, /if \(!narrowFourthSt\.viewing\) \{ narrowBack\.enter\(\); return \}/)
  assert.match(src, /void narrowFourth\.whenSettled\(\)\.then\(enterChatPane\)/)
})

test('#3183 接線：進對話收起來的內頁記著要回來，回名單時接回；點別的大分頁或換分頁就忘記', () => {
  const src = core()
  assert.match(src, /narrowFourth\.leave\(\{ run: narrowBack\.enter, returning: true \}\)/)
  assert.match(src, /showList: \(\) => \{ pane\.showList = true; void Promise\.resolve\(\)\.then\(\(\) => narrowBack\.whenSettled\(\)\)\.then\(\(\) => narrowFourth\.comeBack\(\)\) \}/)
  const v = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8')
  assert.match(v, /if \(key !== FOURTH_SLOT\) narrowFourth\.forget\(\)/)
  assert.match(v, /watch\(tab, \(t, before\) => \{\s*if \(topOf\(t\) !== topOf\(before\)\) narrowFourth\.forget\(\)/, '名單更新時在同一個大分頁裡換設備頁籤，不算離開')
})

test('#4291 第 21 項：有新通知讓回看的是通知最新一則的時間，不看未讀數（#1430 名單重載時未讀數 0→N 不算新通知）', () => {
  const v = voice()
  assert.match(v, /watch\(\(\) => noticeLastAt\(friends\.value\), \(at, before\) => \{ if \(isNewNotice\(before, at\)\) narrowFourth\.noticeArrived\(\) \}\)/)
  assert.match(v, /import \{[^}]*\bisNewNotice\b[^}]*\bnoticeLastAt\b[^}]*\} from '\.\.\/\.\.\/lib\/mobile\/mobile\.mjs'/)
  assert.doesNotMatch(v, /watch\(noticeUnreadN/, '不能再用未讀數變多來判斷新通知')
  assert.equal(v.split('narrowFourth.noticeArrived(').length - 1, 2, '讓回只有兩個來源：通知最新一則的時間、開新夥伴「還沒看到結果」那列')
  assert.match(v, /watch\(\(\) => launchUnseen\.st\.unseen, on => \{ if \(on\) narrowFourth\.noticeArrived\(\) \}\)/)
})
