// #2698 帳號卡左右分欄的接線與樣式：電腦設定頁與手機帳號頁用同一個元件（沒有各刻一份）、舊的額度條與標頭標籤不留死碼、
// 三種外觀的圓環顏色取各外觀現有的變數、版面尺寸（左欄固定、橫條 80%、名稱截斷）都在樣式裡。
// 畫面真正排出來的樣子由冒煙探測（test/smoke/probes/acctColumns.mjs）在瀏覽器量；這裡只守「寫在檔案裡的規則」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { jsSource } from '../helpers/js-module.mjs'
import { DEVICE_ROW_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { QUOTA_TEXT } from '../../ui/lib/account/quota-readers.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const noComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '')
// 頁面原始碼：拿掉 HTML 註解與整行的 // 註解（註解裡提到舊名字不算）
const noMarkupComments = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '')
const panel = noMarkupComments(read('ui/lib/settings/settings-panel.mjs'))
const mhtml = noMarkupComments(read('ui/pages/m/m.html'))
const mjs = jsSource('ui/pages/m/m.js')
const partCss = noComments(read('ui/parts/account-card.css'))
const rule = (css, sel) => { const i = css.indexOf(`${sel}{`); assert.ok(i >= 0, `樣式裡要有 ${sel}`); return css.slice(i, css.indexOf('}', i) + 1) }

test('#2698 電腦設定頁與手機帳號頁都用同一個元件 AsnAccountCard（版面各傳 split／stack），不再各自刻一份帳號卡', () => {
  assert.match(panel, /<asn-account-card[\s\S]*?layout="split"|:layout="[a-zA-Z]*[Ll]ayout"/, '電腦用元件')
  assert.match(panel, /AsnAccountCard/)
  assert.match(mhtml, /<asn-account-card/, '手機用元件')
  assert.match(mhtml, /<asn-account-card[^>]*layout="stack"/)
  assert.match(mjs, /app\.component\('AsnAccountCard', AsnAccountCard\)/)
  for (const [name, src] of [['settings-panel.mjs', panel], ['m.html', mhtml]]) {
    // 設備詳情頁「Claude 登入失效」那一列還在用 m-dv-devrow／m-dv-devname／m-dv-dev，所以只查帳號卡自己的舊標記（整個類別名比對，m-dv-curlost 不算 m-dv-cur）
    for (const old of ['dv-quota', 'dv-bars', 'dv-track', 'dv-fill', 'dv-devrow', 'dv-devbtn', 'dv-devs', 'dv-devread', 'dv-age', 'dv-cur', 'dv-shared', 'dv-who', 'm-dv-quota', 'm-dv-bars', 'm-dv-track', 'm-dv-devs', 'm-dv-devread', 'm-dv-devres', 'm-dv-cur', 'm-dv-planrow', 'm-dv-act', 'm-dv-acct', 'm-dv-qmeta']) {
      assert.ok(!new RegExp(`(?<![\\w-])${old}(?![\\w-])`).test(src), `${name} 不該再有舊的帳號卡標記 ${old}`)
    }
  }
})

test('#2698 「開放查詢」「額度回報」字樣不再當標籤畫在帳號頁（常數也拿掉，免得留死字）；電腦的產生查詢代碼仍走「⋯」選單', () => {
  assert.equal(QUOTA_TEXT.shareOn, undefined)
  assert.equal(DEVICE_ROW_TEXT.read, undefined)
  assert.equal(DEVICE_ROW_TEXT.readTip, '額度回報時間')
  assert.ok(!panel.includes('QUOTA_TEXT.shareOn') && !panel.includes('DEVICE_ROW_TEXT.read '))
  assert.match(panel, /<template #menu>\s*<asn-more-menu/, '⋯ 放進元件的 menu 插槽')
  assert.match(panel, /accountMenuItems\(a\.shared\)/)
})

test('#2698 各鈕的行為不改：電腦照舊送 row-switch／relogin-ask、手機照舊走 acctDevPress／acctReloginPress', () => {
  assert.match(panel, /act\('row-switch', \{ vendor, email: a\.account, node: b\.node, label: b\.label, self: b\.self \}\)/)
  assert.match(panel, /act\('relogin-ask', \{ node: b\.node, kind: b\.relogin \}\)/)
  assert.match(panel, /@switch="b => pressDev\(v\.key, a, b\)"/)
  assert.match(panel, /@relogin="b => pressDev\(v\.key, a, b\)"/)
  assert.match(mhtml, /@switch="b => acctDevPress\(b, a\)"/)
  assert.match(mhtml, /@relogin="b => acctReloginPress\(b, a\.account\)"/)
})

test('#2698 三個頁面都載入 parts/account-card.css（放在基礎樣式與其他零件樣式之後、三套外觀之前）', () => {
  for (const f of ['list/list.html', 'panel/panel.html', 'm/m.html']) {
    const h = fs.readFileSync(new URL(`../../ui/pages/${f}`, import.meta.url), 'utf8')
    const at = h.indexOf('href="../../parts/account-card.css"')
    assert.ok(at > 0, `${f} 載入元件樣式`)
    assert.ok(h.indexOf('href="../../parts/update-panel.css"') < at, `${f}：在 update-panel.css 之後`)
    assert.ok(at < h.indexOf('href="../../themes/modern/modern.css"') && at < h.indexOf('href="../../themes/line/line.css"'), `${f}：在外觀樣式之前（外觀才蓋得過）`)
  }
})

test('#2698 圓環與橫條的顏色：一套變數，門檻在程式（30%／10%）、顏色取各外觀現有的變數', () => {
  const base = partCss
  assert.match(base, /--quota-ok:var\(--online\)/)
  assert.match(base, /--quota-warn:var\(--away\)/)
  assert.match(base, /--quota-low:var\(--busy\)/)
  for (const lv of ['ok', 'mid', 'low']) assert.match(base, new RegExp(`\\.asn-ring\\.lv-${lv}[\\s,{]|\\.lv-${lv}\\{`), `圓環有 ${lv} 色`)
  assert.match(base, /\.asn-acct-five\.lv-mid|\.asn-acct-five\.lv-low/, '橫條也跟著換色')
  const modern = noComments(read('ui/themes/modern/modern.css')), line = noComments(read('ui/themes/line/line.css'))
  assert.match(modern, /--quota-warn:#e0a030/)
  assert.match(modern, /--quota-low:#c4463d/)
  assert.match(line, /--quota-ok:var\(--accent\)/, 'LINE 的綠就是它的主色 #1f9d55')
  assert.match(line, /--quota-warn:#e0a030/)
  assert.match(line, /--quota-low:#c4463d/)
  assert.ok(!/--quota-ok/.test(modern), '現代的綠就是 --online（#3aa76d），不另外寫色值')
})

test('#2698 版面尺寸：左欄固定（電腦 148、手機 104）、右欄吃剩下的、圓環手機 68、橫條只佔 80% 且置中', () => {
  assert.match(rule(partCss, '.asn-acct-body'), /grid-template-columns:var\(--acct-left\) minmax\(0,1fr\)/)
  assert.match(partCss, /\.asn-acct\.is-split\{[^}]*--acct-left:148px/)
  assert.match(partCss, /\.asn-acct\.is-stack\{[^}]*--acct-left:104px/)
  assert.match(partCss, /\.asn-acct\.is-stack\{[^}]*--acct-ring:68px/)
  const track = rule(partCss, '.asn-acct-five-track')
  assert.match(track, /width:80%/)
  assert.match(track, /margin:[^;}]*auto/)
  const top = rule(partCss, '.asn-acct-five-top')
  assert.ok(!/width:80%/.test(top), '上一行字撐滿整格，不跟著縮')
})

test('#2698 標頭與下方之間有分隔線；設備名稱截斷加省略號不換行，標籤與鈕不縮', () => {
  assert.match(rule(partCss, '.asn-acct-head'), /border-bottom:1px solid var\(--line\)/)
  const label = rule(partCss, '.asn-acct-devlabel')
  assert.match(label, /overflow:hidden/)
  assert.match(label, /text-overflow:ellipsis/)
  assert.match(label, /white-space:nowrap/)
  assert.match(label, /min-width:0/)
  assert.match(rule(partCss, '.asn-acct-age'), /flex:none/)
  assert.match(partCss, /\.asn-acct \.dv-devbtn\{[^}]*flex:none/)
})

test('#2698 灰色虛線圈用虛線畫（讀不到、已重置不隱藏）；過舊的額度淡化', () => {
  assert.match(partCss, /\.asn-ring\.is-blank[^{]*\{[^}]*(stroke-dasharray|border:[^;}]*dashed)/)
  assert.match(partCss, /\.asn-acct-quota\.is-stale[^{]*\{[^}]*opacity/)
})

test('#2698 舊的額度條、帳號卡樣式從 style-settings.css 與 mobile.css 刪掉（只留設備頁「這台讀額度」還在用的 dv-accts／dv-acct）', () => {
  const ss = noComments(read('ui/parts/style-settings.css')), mc = noComments(read('ui/themes/base/mobile.css'))
  for (const cls of ['dv-bars', 'dv-bar', 'dv-bl', 'dv-bp', 'dv-br', 'dv-track', 'dv-fill', 'dv-devbtn', 'dv-devrow', 'dv-devs', 'dv-devname', 'dv-devn', 'dv-devread', 'dv-devwhy', 'dv-age', 'dv-cur', 'dv-quota', 'dv-who', 'dv-plan', 'dv-old', 'dv-lost']) assert.ok(!new RegExp(`\\.${cls}(?![\\w-])`).test(ss), `style-settings.css 不該再有 .${cls}`)
  for (const cls of ['m-dv-bars', 'm-dv-bar', 'm-dv-bl', 'm-dv-bp', 'm-dv-br', 'm-dv-track', 'm-dv-fill', 'm-dv-devs', 'm-dv-devread', 'm-dv-devres', 'm-dv-quota', 'm-dv-qmeta', 'm-dv-planrow', 'm-dv-plan', 'm-dv-act', 'm-dv-cur', 'm-dv-lost', 'm-dv-mail', 'm-dv-side', 'm-dv-acct']) assert.ok(!new RegExp(`\\.${cls}(?![\\w-])`).test(mc), `mobile.css 不該再有 .${cls}`)
  // 還有人用的留著：設備詳情的 MiniMax 列（dv-acct／dv-mail／dv-side）、詳情頁登入失效那一列（m-dv-devrow／m-dv-dev）、切換結果行（dv-devres）
  for (const keep of ['dv-acct', 'dv-mail', 'dv-side', 'dv-devres', 'dv-devconfirm']) assert.match(ss, new RegExp(`\\.${keep}[{.,]`), `style-settings.css 還要有 .${keep}`)
  for (const keep of ['m-dv-devrow', 'm-dv-dev', 'm-dv-devname']) assert.match(mc, new RegExp(`\\.${keep}[{.,]`), `mobile.css 還要有 .${keep}`)
})

test('#3196 設備列的「額度讀不到」說明：獨立一行、灰色小字、窄螢幕換行；不用紅字；字從 QUOTA_LINES 來、頁面不各寫一份', () => {
  const note = rule(partCss, '.asn-acct-quotafail')
  assert.match(note, /display:block/, '獨立一行，不擠在名稱與鈕的同一行')
  assert.match(note, /font-size:var\(--fs-1\)/)
  assert.match(note, /color:var\(--muted\)/, '一般說明，不是失敗色')
  assert.match(note, /overflow-wrap:anywhere/, '手機窄（約 360px）時整句換行，不超出卡片')
  assert.ok(!/white-space:\s*nowrap/.test(note) && !/#[0-9a-f]{3,6}/i.test(note), '不鎖單行、不寫死紅色')
  const card = noMarkupComments(read('ui/parts/account-card.mjs'))
  assert.match(card, /<small class="asn-acct-quotafail" v-if="b\.quotaNote">\{\{ b\.quotaNote \}\}<\/small>/, '畫面只畫設備列算好的 quotaNote')
  assert.ok(!card.includes('autostart-blocked'), '紅字 class 只給真的被擋住的錯誤')
  for (const [name, src] of [['settings-panel.mjs', panel], ['m.html', mhtml], ['account-card.mjs', card]]) assert.ok(!src.includes('額度暫時讀不到') && !src.includes('最後成功讀到'), `${name} 不自己寫這句話`)
  // 電腦與手機都走同一個設備列函式、同一個元件，不分開寫
  assert.match(panel, /accountDeviceRows\(/)
  assert.match(read('ui/pages/m/use-account-switch.mjs'), /accountDeviceRows\(/)
})

test('#3186 設備名稱區最少寬度跟著「N 分鐘前」小標的字級走：放不下小標時鈕換到下一行，小標的框線不被擠斷（排版由冒煙探測 acctAge 在 360／387／388／412 寬量）', () => {
  const basis = /flex:1 1 max\(4em,calc\(var\(--fs-1\) \* (\d+(?:\.\d+)?) \+ (\d+)px\)\)/.exec(rule(partCss, '.asn-acct-devname'))
  assert.ok(basis, '名稱區的 flex-basis 用小標字級 --fs-1 換算')
  assert.ok(Number(basis[1]) >= 3.7 && Number(basis[2]) >= 16, `基準寬至少 3.7 個小標字級加 16px，實際 ${basis[1]}、${basis[2]}px`)
  assert.match(rule(partCss, '.asn-acct-devname'), /min-width:0/)
})

test('#3406 帳號卡標頭信箱一列不換行：太長截斷加省略號（同設備名稱的做法），完整信箱在 title', () => {
  const mail = rule(partCss, '.asn-acct-mail')
  assert.match(mail, /white-space:nowrap/)
  assert.match(mail, /overflow:hidden/)
  assert.match(mail, /text-overflow:ellipsis/)
  assert.match(mail, /min-width:0/)
  assert.ok(!/overflow-wrap:anywhere/.test(mail), '不准任意斷行，手機寬度下信箱不該斷成兩行')
  const card = noMarkupComments(read('ui/parts/account-card.mjs'))
  assert.match(card, /<span class="asn-acct-mail" :title="acct\.account">\{\{ acct\.account \}\}<\/span>/)
})
