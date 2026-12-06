// 守門：手機結果提示避開底部控制項（#2604／1763-17，畫面規範〈四之一〉位置 D 的手機規則）。
// 手機沒有「哪一區」可說（呼叫端不給 at），提示改找底部的控制項、放在它的上方：
//   data-toast-anchor="sheet"＝底部浮層（抽屜、選單），開著時優先；"foot"＝頁面底部的控制項（輸入列、終端按鍵列、個人頁的狀態與登出、帳號頁的關閉鈕）。
// 這支分三段：
//   ① 純函式 toastPlace 的 'above' 模式、toastAnchorStyle 的找錨點順序（happy-dom 不排版，方框用假的）
//   ② 結構守門：每個手機的底部浮層、對話輸入列、個人頁、帳號頁都掛了錨點；錨點名稱不打錯；電腦版的畫面不多出錨點
//   ③ kit.css 的預設值只在找不到錨點時用（72px 只有 line 外觀的底部分頁列才有）
// 真的掛起來量矩形、三套外觀 × 兩種寬度不重疊，在 test/smoke/probes/mToastFoot.mjs（m-toast-* 情境）。
// 還原驗證：把錨點拿掉、或把 'above' 的算法改壞，這裡與冒煙都會紅（做法與結果寫在 PR 說明）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsnToast, TOAST_AT, TOAST_FOOT, dismissResult, showResult, toastAnchorStyle, toastPlace } from '../../ui/lib/core/ui-kit.mjs'
import { mountComponent } from '../helpers/render.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const read = p => fs.readFileSync(path.join(UI, p), 'utf8').replace(/\r\n/g, '\n')
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const box = (el, r) => { el.getBoundingClientRect = () => ({ ...r, width: r.right - r.left, height: r.bottom - r.top }) }
const SKIP_DIRS = new Set(['vendor', 'node_modules'])
/** ui 底下所有 html／mjs／js 檔的完整路徑（vendor 與 node_modules 不算） */
function* uiFiles(dir = UI) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* uiFiles(p)
    else if (/\.(?:html|mjs|js)$/.test(e.name)) yield p
  }
}
const rel = p => path.relative(UI, p).replace(/\\/g, '/')
const HIDDEN = { left: 0, right: 0, top: 0, bottom: 0 }
const VIEW_W = 412, VIEW_H = 800

// ---- ① 純函式 ----
test('#2604 toastPlace "above"：提示的下緣離錨點上緣 8、只給 bottom（左右與寬度照 CSS 置中）；錨點在畫面外或看不到回 null', () => {
  const r = { left: 16, right: 396, top: 600, bottom: 656, width: 380, height: 56 }
  assert.deepEqual(toastPlace(r, VIEW_H, 'above', VIEW_W), { bottom: '208px' })   // 800 - 600 + 8
  assert.equal(toastPlace({ ...r, width: 0 }, VIEW_H, 'above', VIEW_W), null, '方框全 0（藏起來）')
  assert.equal(toastPlace(null, VIEW_H, 'above', VIEW_W), null)
  assert.equal(toastPlace(r, 0, 'above', VIEW_W), null, '沒有視窗高度')
  // 手機的分頁橫向排開：別頁的錨點在畫面右邊（左緣 ≥ 視窗寬）或左邊（右緣 ≤ 0），不算看得到
  assert.equal(toastPlace({ ...r, left: 412, right: 792 }, VIEW_H, 'above', VIEW_W), null, '在畫面右邊的分頁')
  assert.equal(toastPlace({ ...r, left: -412, right: -32 }, VIEW_H, 'above', VIEW_W), null, '在畫面左邊的分頁')
  assert.equal(toastPlace({ ...r, top: 800, bottom: 856 }, VIEW_H, 'above', VIEW_W), null, '整個在畫面下面（還沒捲到）')
  assert.equal(toastPlace({ ...r, top: -80, bottom: -24 }, VIEW_H, 'above', VIEW_W), null, '整個在畫面上面（已經捲過）')
  assert.notEqual(toastPlace({ ...r, left: 411, right: 791 }, VIEW_H, 'above', VIEW_W), null, '還有一條邊在畫面內就算看得到')
})

test('#2604 toastPlace "above"：錨點不在底部（下緣離視窗底邊超過 240，例如內容很短的頁、關閉鈕停在畫面中間）回 null，提示留在預設位置不往上跳', () => {
  const mid = { left: 16, right: 396, top: 400, bottom: 448, width: 380, height: 48 }   // 設備頁：三台設備下面的「關閉」
  assert.equal(toastPlace(mid, VIEW_H, 'above', VIEW_W), null)
  assert.equal(toastPlace({ ...mid, top: 512, bottom: 560 }, VIEW_H, 'above', VIEW_W), null, '下緣剛好離底邊 240＝不算在底部')
  assert.deepEqual(toastPlace({ ...mid, top: 513, bottom: 561 }, VIEW_H, 'above', VIEW_W), { bottom: '295px' }, '再低 1 像素就算（個人頁的「狀態」那一組在這一帶）')
  assert.deepEqual(toastPlace(mid, 460, 'above', VIEW_W), { bottom: '68px' }, '視窗縮到 460 高（例如跳出鍵盤）時，同一個錨點就在底部了')
})

test('#2604 toastPlace "above"：錨點太高（浮層幾乎占滿畫面）時，提示不跑出畫面頂端；沒給視窗寬度時不看左右', () => {
  const tall = { left: 0, right: 412, top: 40, bottom: 800, width: 412, height: 760 }
  assert.deepEqual(toastPlace(tall, VIEW_H, 'above', VIEW_W), { bottom: '736px' }, '最多升到離頂端 64（一行提示加間距）')
  assert.deepEqual(toastPlace({ ...tall, top: 700 }, VIEW_H, 'above', VIEW_W), { bottom: '108px' })
  assert.deepEqual(toastPlace({ ...tall, left: 5000, right: 5412, top: 700 }, VIEW_H, 'above'), { bottom: '108px' }, '沒給寬度＝不看左右')
  assert.deepEqual(toastPlace({ ...tall, top: 799.6 }, VIEW_H, 'above', VIEW_W), { bottom: '8px' }, '四捨五入、不出負值')
})

test('#2604 toastPlace 其他模式不變：電腦的下緣、上緣照舊（回傳的欄位與數字都沒動）', () => {
  const r = { left: 450, right: 890, top: 140, bottom: 480, width: 440, height: 340 }
  assert.deepEqual(toastPlace(r, 640), { left: '670px', bottom: '168px', maxWidth: '424px' })
  assert.deepEqual(toastPlace(r, 640, 'bottom'), { left: '670px', bottom: '168px', maxWidth: '424px' })
  assert.deepEqual(toastPlace(r, 640, 'top'), { left: '670px', top: '148px', bottom: 'auto', maxWidth: '424px' })
})

test('#2604 TOAST_FOOT 只有 sheet 與 foot，跟電腦的 TOAST_AT（chat、list）不重名', () => {
  assert.deepEqual([...TOAST_FOOT], ['sheet', 'foot'])
  assert.deepEqual([...TOAST_AT], ['chat', 'list'])
  assert.deepEqual(TOAST_FOOT.filter(n => TOAST_AT.includes(n)), [])
})

// ---- toastAnchorStyle 找錨點的順序 ----
const mountAnchors = tpl => mountComponent({ template: `<div>${tpl}</div>` }, {})

test('#2604 toastAnchorStyle 手機（沒給 at）：找 foot 錨點，放在它上方；一個都找不到回 null（走 kit.css 預設位置）', () => {
  const m = mountAnchors('<div id="f" data-toast-anchor="foot"></div>')
  try {
    box(m.find('#f'), { left: 0, right: 412, top: 700, bottom: 760 })
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '108px' })
    box(m.find('#f'), HIDDEN)   // 錨點藏起來
    assert.equal(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), null, '看不到的錨點不算，退回預設位置')
  } finally { m.unmount() }
  const none = mountAnchors('<div></div>')
  try { assert.equal(toastAnchorStyle('', none.document, VIEW_H, VIEW_W), null, '畫面上沒有任何錨點') } finally { none.unmount() }
})

test('#2604 toastAnchorStyle：好幾個 foot 錨點取第一個「看得到」的（藏起來的、在畫面外的分頁略過），不是第一個', () => {
  const m = mountAnchors('<div id="a" data-toast-anchor="foot"></div><div id="b" data-toast-anchor="foot"></div><div id="c" data-toast-anchor="foot"></div>')
  try {
    box(m.find('#a'), HIDDEN)                                              // 藏起來
    box(m.find('#b'), { left: 412, right: 792, top: 700, bottom: 760 })      // 別頁（在畫面右邊）
    box(m.find('#c'), { left: 0, right: 412, top: 650, bottom: 700 })        // 目前這頁
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '158px' }, '選到第三個')
    box(m.find('#a'), { left: 0, right: 412, top: 720, bottom: 760 })        // 第一個看得到就用第一個
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '88px' })
  } finally { m.unmount() }
})

test('#2604 toastAnchorStyle 順序：底部浮層 sheet 優先於 at 指定的區，at 指定的區優先於 foot；電腦（沒有 sheet、foot）行為不變', () => {
  const m = mountAnchors('<div id="s" data-toast-anchor="sheet"></div><div id="c" data-toast-anchor="chat"></div><div id="f" data-toast-anchor="foot"></div>')
  try {
    box(m.find('#s'), { left: 0, right: 412, top: 300, bottom: 800 })
    box(m.find('#c'), { left: 0, right: 412, top: 100, bottom: 640 })
    box(m.find('#f'), { left: 0, right: 412, top: 650, bottom: 760 })
    assert.deepEqual(toastAnchorStyle('chat', m.document, VIEW_H, VIEW_W), { bottom: '508px' }, '浮層開著：在浮層上方（800 - 300 + 8）')
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '508px' }, '沒給 at 也一樣')
    box(m.find('#s'), HIDDEN)   // 浮層關了
    assert.equal(toastAnchorStyle('chat', m.document, VIEW_H, VIEW_W).left, '206px', '給了 at：照舊放在對話區下緣（電腦與手機的訊息區）')
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '158px' }, '沒給 at：放在 foot 上方')
    box(m.find('#f'), HIDDEN)
    assert.equal(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), null, '只剩區錨點、沒給 at：沒有行內位置（同 #2425）')
    assert.equal(toastAnchorStyle('nowhere', m.document, VIEW_H, VIEW_W), null)
  } finally { m.unmount() }
})

test('#2604 AsnToast：手機（沒給 at）依 foot 錨點只寫 bottom，不寫 left、寬度；錨點不見就沒有行內位置；換一則會重算', async () => {
  const anchor = mountAnchors('<div id="f" data-toast-anchor="foot"></div>')
  const el = anchor.find('#f')
  box(el, { left: 0, right: VIEW_W, top: 690, bottom: 760 })
  const old = { h: Object.getOwnPropertyDescriptor(globalThis, 'innerHeight'), w: Object.getOwnPropertyDescriptor(globalThis, 'innerWidth') }
  Object.defineProperty(globalThis, 'innerHeight', { value: VIEW_H, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'innerWidth', { value: VIEW_W, configurable: true, writable: true })
  const m = mountComponent(AsnToast, {})
  try {
    await settle(m)
    showResult('fail', '帳號切換沒有完成，請稍後再試。')
    await settle(m)
    const st = m.find('.asn-toast').getAttribute('style') || ''
    assert.match(st, /bottom:\s*118px/, '800 - 690 + 8')
    assert.doesNotMatch(st, /left|max-width/, '左右與寬度交給 CSS（置中、不超出畫面）')
    box(el, HIDDEN)
    showResult('fail', '再來一則')
    await settle(m)
    assert.doesNotMatch(m.find('.asn-toast').getAttribute('style') || '', /bottom/, '錨點不見＝預設位置（kit.css）')
  } finally {
    dismissResult()
    if (old.h) Object.defineProperty(globalThis, 'innerHeight', old.h); else delete globalThis.innerHeight
    if (old.w) Object.defineProperty(globalThis, 'innerWidth', old.w); else delete globalThis.innerWidth
    m.unmount(); anchor.unmount()
  }
})

// ---- ② 結構守門 ----
const anchored = tag => /data-toast-anchor="sheet"/.test(tag)

test('#2604 結構：手機每一個底部浮層（m-ops-panel）都掛 sheet 錨點，新增浮層忘了掛就紅', () => {
  const found = []
  for (const p of uiFiles()) {
    for (const m of fs.readFileSync(p, 'utf8').matchAll(/<section\b[^>]*\bm-ops-panel\b[^>]*>/g)) found.push({ file: rel(p), tag: m[0] })
  }
  const files = new Set(found.map(f => f.file))
  assert.deepEqual([...files].sort(), ['pages/m/m.html', 'parts/relogin-drawer.mjs'], '底部浮層只在手機頁與重新登入抽屜（多了一處就要決定它掛不掛錨點）')
  assert.ok(found.length >= 11, `應有 10 個以上（m.html 十個、重新登入抽屜一個），實際 ${found.length}`)
  const bare = found.filter(f => !anchored(f.tag))
  assert.deepEqual(bare.map(f => `${f.file}：${f.tag.slice(0, 90)}`), [], '這些底部浮層沒有 data-toast-anchor="sheet"，手機的提示會壓在它上面')
  assert.ok(found.some(f => f.file === 'parts/relogin-drawer.mjs' && anchored(f.tag)), '重新登入抽屜（風險最高：整個抽屜都是控制項）要有 sheet 錨點')
})

test('#2604 結構：對話輸入列與終端按鍵列只在手機掛 foot 錨點（電腦的 DOM 不多出屬性）', () => {
  const t = read('lib/chat/chatpane/template.mjs')
  const line = re => t.split('\n').find(l => re.test(l)) ?? ''
  assert.match(line(/class="compose-row"/), /:data-toast-anchor="phone \? 'foot' : null"/, '輸入列：手機才是 foot 錨點')
  assert.match(line(/class="m-term-keys"/), /:data-toast-anchor="phone \? 'foot' : null"/, '終端按鍵列：手機才是 foot 錨點')
  assert.doesNotMatch(t, /(?<![:\w-])data-toast-anchor="foot"/, '對話窗版面不准寫死 foot（電腦也會有）')
  assert.match(t, /data-toast-anchor="chat"|ref="msgs"/, '訊息區的 chat 錨點在 chatpane.mjs，沒搬動')
})

test('#2604 結構：個人頁（手機版面）的「狀態」那一組掛 foot 錨點，電腦版面（split）沒有', () => {
  const src = read('parts/profile-panel.mjs')
  const [split, stack] = src.split('<template v-else>')
  assert.ok(stack, '找得到手機（stack）版面')
  assert.match(stack, /<label data-toast-anchor="foot">狀態<select/, '狀態、個人訊息、登出是個人頁最下面的一組控制項，提示放在它們上方')
  assert.doesNotMatch(split, /data-toast-anchor/, '電腦（split）版面沒有錨點')
})

test('#2604 結構：通知頁底部的去處列是 foot 錨點', () => {
  assert.match(read('pages/m/m.html'), /<ul class="m-notice-go" data-toast-anchor="foot"/)
})

test('#2604 結構：帳號頁底部的「關閉／返回」鈕（三種畫面）都是 foot 錨點', () => {
  const html = read('pages/m/m.html')
  const closes = [...html.matchAll(/<button[^>]*\bm-ops-cancel\b[^>]*@click="closePage"[^>]*>/g)].map(m => m[0])
  assert.equal(closes.length, 3, '帳號頁的帳號列表、設備詳情、切換進度各一個')
  assert.deepEqual(closes.filter(b => !/data-toast-anchor="foot"/.test(b)), [], '每一個都要是 foot 錨點')
})

test('#2604 結構：data-toast-anchor 的名稱只准是 chat、list、sheet、foot（打錯字就沒有人找得到）', () => {
  const allowed = new Set([...TOAST_AT, ...TOAST_FOOT])
  const bad = []
  for (const p of uiFiles()) {
    for (const m of fs.readFileSync(p, 'utf8').matchAll(/data-toast-anchor="([^"]*)"/g)) {
      // 動態寫法 :data-toast-anchor="phase === 'ended' ? 'chat' : null"：只看問號後面的字串（前面是條件）；ui-kit 的選擇器 [data-toast-anchor="${name}"] 是找錨點的程式，不是錨點
      if (m[1].includes('${')) continue
      const vals = m[1].includes('?') ? [...m[1].slice(m[1].indexOf('?')).matchAll(/'([^']*)'/g)].map(x => x[1]) : [m[1]]
      for (const v of vals) if (!allowed.has(v)) bad.push(`${rel(p)}：${v}`)
    }
  }
  assert.deepEqual(bad, [])
})

// ---- ③ CSS ----
test('#2604 kit.css：--toast-bottom 只是找不到錨點時的預設（貼底邊）；72px 只有 line 外觀有底部分頁列才加，對話頁收起分頁列時不加', () => {
  const kit = read('themes/base/kit.css')
  const mBody = kit.split('\n').find(l => /^\s*--toast-bottom:calc\(env\(safe-area-inset-bottom/.test(l))
  assert.ok(mBody, '手機（.m-body）有自己的預設')
  assert.match(mBody, /var\(--sp-5\)/, '預設只是貼著底邊留一個間距')
  assert.doesNotMatch(kit.slice(kit.indexOf('.m-body{'), kit.indexOf('/* ---- 按鈕')), /72px/, '底部分頁列的 72px 不放在共用預設（aero、modern 的分頁列在頂端）')
  const line = read('themes/line/line.css')
  assert.match(line, /:root\[data-skin="line"\] body\.m-body\{--toast-bottom:calc\(env\(safe-area-inset-bottom,0px\) \+ 72px\)\}/, 'line 外觀：底部有 58px 分頁列，預設位置浮在它上方')
  assert.match(line, /:root\[data-skin="line"\] body\.m-body:has\(\.m-page\[data-line-chat\]\)\{--toast-bottom:calc\(env\(safe-area-inset-bottom,0px\) \+ var\(--sp-5\)\)\}/, '對話頁分頁列收起來：回到貼底邊')
  assert.match(line, /\.m-page\[data-line-chat\] \.m-tabs\{display:none\}/, '分頁列在對話頁真的收起來（上一條的前提）')
})
