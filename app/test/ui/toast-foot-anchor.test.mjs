// 守門：手機結果提示避開底部控制項（#2604／1763-17，畫面規範〈四之一〉位置 D 的手機規則）。
// 手機沒有「哪一區」可說（呼叫端不給 at），提示改找底部的控制項、放在它的上方：
//   data-toast-anchor="sheet"＝底部浮層（抽屜、選單），開著時優先；"foot"＝頁面底部的控制項（輸入列、終端按鍵列、個人頁的狀態與個人訊息與登出、設備詳情的改名與移除）。
// 這支分三段：
//   ① 純函式 toastPlace 的 'above' 模式（要不要移位、多行長提示不出畫面頂端）、toastAnchorStyle 的找錨點（順序、同名合成一組）、toastViewH（happy-dom 不排版，方框用假的）
//   ② 結構守門：每個手機的底部浮層、對話輸入列、個人頁、帳號頁都掛了錨點；錨點名稱不打錯；電腦版的畫面不多出錨點
//   ③ kit.css 的預設值只在找不到錨點時用（72px 只有 line 外觀的底部分頁列才有）
// 真的掛起來量矩形、三套外觀 × 兩種寬度不重疊（短提示與 80 字長提示各一次），在 test/smoke/probes/mToastFoot.mjs（m-toast-* 情境）。
// 還原驗證：把錨點拿掉、或把 'above' 的算法改壞，這裡與冒煙都會紅（做法與結果寫在 PR 說明）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsnToast, TOAST_AT, TOAST_ABOVE, dismissResult, showResult, toastAnchorStyle, toastPlace, toastViewH } from '../../ui/lib/core/ui-kit.mjs'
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
// 提示放在預設位置（kit.css）時的方框 { top, height }：一般外觀離底邊 16、line 外觀 72（浮在分頁列上方）、長提示折成四行（104 高）
const ONE = { top: 728, height: 56 }, LINE = { top: 672, height: 56 }, FOUR = { top: 680, height: 104 }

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

test('#2604 toastPlace "above"：要不要移位看「預設位置的提示」——蓋到或離不到一個提示高度才移到錨點上方，錨點離得遠回 null（提示不往上跳去蓋住內容）', () => {
  const at = (bottom, h = 48) => ({ left: 16, right: 396, top: bottom - h, bottom, width: 380, height: h })
  // 一般外觀：提示上緣 728，錨點下緣高過 728 - 56 = 672 以上才算離得遠
  assert.equal(toastPlace(at(448), VIEW_H, 'above', VIEW_W, ONE), null, '設備頁：三台設備下面的「關閉」停在畫面中間')
  assert.equal(toastPlace(at(672), VIEW_H, 'above', VIEW_W, ONE), null, '剛好離一個提示高度＝還不用移')
  assert.deepEqual(toastPlace(at(673), VIEW_H, 'above', VIEW_W, ONE), { bottom: '183px' }, '再低 1 像素就移：800 - 625 + 8')
  // 預設位置跟著外觀走：line 外觀提示上緣 672（浮在 58px 分頁列上方），門檻跟著升到 616——寫死一個距離做不到
  assert.equal(toastPlace(at(616), VIEW_H, 'above', VIEW_W, LINE), null)
  assert.notEqual(toastPlace(at(617), VIEW_H, 'above', VIEW_W, LINE), null)
  assert.equal(toastPlace(at(617), VIEW_H, 'above', VIEW_W, ONE), null, '同一個錨點在一般外觀不用移（門檻 672），在 line 外觀要移：門檻不是同一條線')
  // 多行的長提示：高度 104、預設上緣 680，門檻升到 576
  assert.equal(toastPlace(at(600), VIEW_H, 'above', VIEW_W, ONE), null, '一行提示碰不到')
  assert.deepEqual(toastPlace(at(600), VIEW_H, 'above', VIEW_W, FOUR), { bottom: '256px' }, '四行提示的預設位置高了，會蓋到＝要移：800 - 552 + 8')
  // 視窗縮到 460 高（例如跳出鍵盤）：提示上緣跟著到 388，同一個錨點就在底部了
  assert.deepEqual(toastPlace(at(448), 460, 'above', VIEW_W, { top: 388, height: 56 }), { bottom: '68px' })
  // 沒給或量不到提示（高度 0）：用一行高加 line 外觀的 72 估，門檻 616——偏保守
  assert.equal(toastPlace(at(616), VIEW_H, 'above', VIEW_W), null)
  assert.notEqual(toastPlace(at(617), VIEW_H, 'above', VIEW_W, { top: 0, height: 0 }), null)
  assert.deepEqual(toastPlace(at(617), VIEW_H, 'above', VIEW_W, { top: NaN, height: 56 }), toastPlace(at(617), VIEW_H, 'above', VIEW_W), '量到的上緣不是有限的數字＝量不到，照估的算（不是拿 NaN 去比、讓判斷全部失效）')
})

test('#2604 toastPlace "above"：移位只准往上、不准往下——錨點方框落在預設位置下方（登出被底部分頁列遮住，方框 top 780、bottom 830）時，提示留在預設位置，不往下掉去蓋分頁列', () => {
  const half = { left: 16, right: 396, top: 780, bottom: 830, width: 380, height: 50 }   // 半露在畫面底端
  assert.deepEqual(toastPlace(half, VIEW_H, 'above', VIEW_W, LINE), { bottom: '72px' }, 'line 外觀預設上緣 672、下緣 728（離底 72）：照錨點算會得到 28＝提示掉到 716～772 蓋住分頁列，改成不低於預設')
  assert.deepEqual(toastPlace(half, VIEW_H, 'above', VIEW_W, ONE), { bottom: '28px' }, '一般外觀預設離底 16：照錨點算的 28 本來就比預設高，照算')
  // 掃過錨點位置與各種預設位置：只要移位，提示的下緣離底邊的距離一定不小於預設位置的
  for (const def of [ONE, LINE, FOUR]) {
    for (const top of [400, 560, 640, 700, 740, 780, 799]) {
      const p = toastPlace({ left: 16, right: 396, top, bottom: top + 50, width: 380, height: 50 }, VIEW_H, 'above', VIEW_W, def)
      if (p) assert.ok(parseFloat(p.bottom) >= VIEW_H - (def.top + def.height), `預設上緣 ${def.top}、高 ${def.height}、錨點上緣 ${top}：提示往下掉到 bottom ${p.bottom}`)
    }
  }
})

test('#2604 toastPlace "above"：提示（含多行長提示）不跑出畫面頂端；錨點太高放不下就貼頂端，不退回預設位置去蓋底部的控制項；沒給視窗寬度時不看左右', () => {
  const tall = { left: 0, right: 412, top: 40, bottom: 800, width: 412, height: 760 }
  assert.deepEqual(toastPlace(tall, VIEW_H, 'above', VIEW_W), { bottom: '736px' }, '一行：最多升到離頂端 8，提示上緣在 8')
  assert.deepEqual(toastPlace(tall, VIEW_H, 'above', VIEW_W, FOUR), { bottom: '688px' }, '四行（104 高）：升得更少，上緣仍在 8')
  assert.deepEqual(toastPlace({ ...tall, top: 700 }, VIEW_H, 'above', VIEW_W), { bottom: '108px' })
  assert.deepEqual(toastPlace({ ...tall, left: 5000, right: 5412, top: 700 }, VIEW_H, 'above'), { bottom: '108px' }, '沒給寬度＝不看左右')
  assert.deepEqual(toastPlace({ ...tall, top: 799.6 }, VIEW_H, 'above', VIEW_W), { bottom: '8px' }, '四捨五入、不出負值')
  assert.deepEqual(toastPlace(tall, VIEW_H, 'above', VIEW_W, { top: 0, height: 900 }), { top: '8px', bottom: 'auto' }, '提示比畫面還高：改成上緣貼頂端，不夾成 bottom 0（那會讓上緣跑出畫面）')
  // 掃過各種提示高度與錨點位置：提示上緣永遠 ≥ 8；放得下時（錨點上緣離頂端 ≥ 高度 + 16）提示的下緣一定在錨點上緣之上、不蓋到錨點
  for (const height of [56, 80, 104, 128, 152]) {
    for (const top of [0, 40, 100, 160, 300, 700]) {
      const p = toastPlace({ left: 0, right: 412, top, bottom: 800, width: 412, height: 800 - top }, VIEW_H, 'above', VIEW_W, { top: VIEW_H - 16 - height, height })
      const bottom = parseFloat(p.bottom)
      assert.ok(VIEW_H - bottom - height >= 8, `高 ${height}、錨點上緣 ${top}：提示上緣 ${VIEW_H - bottom - height} 跑出頂端`)
      if (top >= height + 16) assert.ok(VIEW_H - bottom <= top, `高 ${height}、錨點上緣 ${top}：放得下卻蓋到錨點`)
    }
  }
})

test('#2604 toastPlace 其他模式不變：電腦的下緣、上緣照舊（回傳的欄位與數字都沒動）', () => {
  const r = { left: 450, right: 890, top: 140, bottom: 480, width: 440, height: 340 }
  assert.deepEqual(toastPlace(r, 640), { left: '670px', bottom: '168px', maxWidth: '424px' })
  assert.deepEqual(toastPlace(r, 640, 'bottom'), { left: '670px', bottom: '168px', maxWidth: '424px' })
  assert.deepEqual(toastPlace(r, 640, 'top'), { left: '670px', top: '148px', bottom: 'auto', maxWidth: '424px' })
})

test('#2604 TOAST_ABOVE 只有 sheet 與 foot，跟電腦的 TOAST_AT（chat、list）不重名', () => {
  assert.deepEqual([...TOAST_ABOVE], ['sheet', 'foot'])
  assert.deepEqual([...TOAST_AT], ['chat', 'list'])
  assert.deepEqual(TOAST_ABOVE.filter(n => TOAST_AT.includes(n)), [])
})

test('#2604 toastViewH：有 visualViewport 用它的高度（鍵盤、縮放會讓它變小），沒有或讀到 0 退回 innerHeight', () => {
  assert.equal(toastViewH({ visualViewport: { height: 520 }, innerHeight: 800 }), 520)
  assert.equal(toastViewH({ innerHeight: 800 }), 800)
  assert.equal(toastViewH({ visualViewport: { height: 0 }, innerHeight: 800 }), 800)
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

test('#2604 toastAnchorStyle：好幾個 foot 錨點只算「看得到」的（藏起來的、在畫面外的分頁略過），取上緣最高的，不是 DOM 裡第一個', () => {
  const m = mountAnchors('<div id="a" data-toast-anchor="foot"></div><div id="b" data-toast-anchor="foot"></div><div id="c" data-toast-anchor="foot"></div>')
  try {
    box(m.find('#a'), HIDDEN)                                              // 藏起來
    box(m.find('#b'), { left: 412, right: 792, top: 600, bottom: 760 })      // 別頁（在畫面右邊，上緣更高也不算）
    box(m.find('#c'), { left: 0, right: 412, top: 650, bottom: 700 })        // 目前這頁
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '158px' }, '選到第三個')
    box(m.find('#a'), { left: 0, right: 412, top: 720, bottom: 760 })        // DOM 裡第一個看得到，但比 #c 低：取 #c（上緣 650）
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '158px' }, '上緣最高的 650，不是第一個的 720（那會是 88）')
    box(m.find('#a'), { left: 0, right: 412, top: 600, bottom: 640 })        // #a 比 #c 高：取 #a
    assert.deepEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W), { bottom: '208px' })
  } finally { m.unmount() }
})

test('#2604 toastAnchorStyle：量提示在預設位置的方框最多量一次（量不到得 null 也不重量），sheet 與 foot 各看一次也一樣', () => {
  const m = mountAnchors('<div id="s" data-toast-anchor="sheet"></div><div id="f" data-toast-anchor="foot"></div>')
  try {
    box(m.find('#s'), { left: 0, right: VIEW_W, top: 100, bottom: 150 })   // 離底部很遠：浮層不用移位，接著才輪到 foot
    box(m.find('#f'), { left: 0, right: VIEW_W, top: 700, bottom: 760 })
    let n = 0
    assert.notEqual(toastAnchorStyle('', m.document, VIEW_H, VIEW_W, () => { n++; return null }), null)
    assert.equal(n, 1, '量不到（null）也算量過；用 ??= 會在 foot 再量一次')
  } finally { m.unmount() }
})

test('#2604 toastAnchorStyle：同名的錨點合起來當一組——個人頁的狀態、個人訊息、登出分在表單卡裡外，只有下面的在底部也要放在整組上面；整組離底部很遠就不動', () => {
  const m = mountAnchors('<div id="s" data-toast-anchor="foot"></div><div id="p" data-toast-anchor="foot"></div><div id="o" data-toast-anchor="foot"></div>')
  const place = (s, p, o) => { box(m.find('#s'), s); box(m.find('#p'), p); box(m.find('#o'), o); return toastAnchorStyle('', m.document, VIEW_H, VIEW_W, () => ONE) }
  try {
    const status = { left: 16, right: 396, top: 300, bottom: 380 }, psm = { left: 16, right: 396, top: 390, bottom: 470 }, logout = { left: 16, right: 396, top: 700, bottom: 760 }
    assert.deepEqual(place(status, psm, logout), { bottom: '508px' }, '登出在底部：整組算進來，放在「狀態」上方（800 - 300 + 8）')
    assert.equal(place(status, psm, HIDDEN), null, '登出還在畫面下面（沒捲到）、其餘離底部很遠：不動')
    assert.deepEqual(place(status, { ...psm, top: 600, bottom: 690 }, { ...logout, top: 800, bottom: 860 }), { bottom: '508px' }, '個人訊息已在底部、登出還沒捲到：照樣放在「狀態」上方，不蓋到上面的下拉選單')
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
    // 鍵盤跳出來：看得到的高度（visualViewport）縮成 600，量位置要用它，不是 innerHeight 的 800
    Object.defineProperty(globalThis, 'visualViewport', { value: { height: 600 }, configurable: true, writable: true })
    box(el, { left: 0, right: VIEW_W, top: 500, bottom: 560 })
    assert.deepEqual(toastAnchorStyle('', anchor.document), { bottom: '108px' }, '600 - 500 + 8（改用 innerHeight 的 800 算，錨點下緣 560 離預設位置還有一個提示高度以上，不會移位、回 null）')
  } finally {
    dismissResult()
    delete globalThis.visualViewport
    if (old.h) Object.defineProperty(globalThis, 'innerHeight', old.h); else delete globalThis.innerHeight
    if (old.w) Object.defineProperty(globalThis, 'innerWidth', old.w); else delete globalThis.innerWidth
    m.unmount(); anchor.unmount()
  }
})

test('#2604 AsnToast：量提示在預設位置的方框（先拿掉行內位置再量）；80 字長提示折成多行，依實際高度決定移不移、不跑出畫面頂端', async () => {
  const LONG = '帳號切換沒有完成：這台設備目前連不上伺服器，可能是網路暫時不穩，也可能是登入已經過期。請先確認網路連線正常，再回到帳號頁按一次「重新登入」，仍然不行請稍後再試。'
  assert.equal([...LONG].length, 80, '規格上限約 80 字')
  const anchor = mountAnchors('<div id="f" data-toast-anchor="foot"></div>')
  const el = anchor.find('#f')
  const old = { h: Object.getOwnPropertyDescriptor(globalThis, 'innerHeight'), w: Object.getOwnPropertyDescriptor(globalThis, 'innerWidth') }
  Object.defineProperty(globalThis, 'innerHeight', { value: VIEW_H, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'innerWidth', { value: VIEW_W, configurable: true, writable: true })
  const m = mountComponent(AsnToast, {})
  // happy-dom 不排版：假裝提示的高度依字數（一行 56、長的折四行 104），預設離底邊 16；有行內 bottom 就照它放——
  // 量的時候若沒先拿掉行內位置，量到的就不是預設位置，下面短提示那一條會紅
  const proto = globalThis.Element.prototype, real = proto.getBoundingClientRect
  proto.getBoundingClientRect = function () {
    if (!this.classList?.contains('asn-toast')) return real.call(this)
    const height = this.textContent.length > 30 ? 104 : 56, bottom = this.style.bottom ? parseFloat(this.style.bottom) : 16
    return { left: 0, right: VIEW_W, width: VIEW_W, height, top: VIEW_H - bottom - height, bottom: VIEW_H - bottom }
  }
  const style = () => m.find('.asn-toast').getAttribute('style') || ''
  try {
    await settle(m)
    box(el, { left: 0, right: VIEW_W, top: 600, bottom: 650 })
    showResult('fail', '帳號切換沒有完成，請稍後再試。')
    await settle(m)
    assert.doesNotMatch(style(), /bottom/, '一行提示：預設位置離錨點還有一個提示高度以上，不移')
    showResult('fail', LONG)
    await settle(m)
    assert.match(style(), /bottom:\s*208px/, '同一個錨點，長提示折成多行、預設位置高了，會蓋到＝移到錨點上方（800 - 600 + 8）')
    box(el, { left: 0, right: VIEW_W, top: 40, bottom: 800 })
    showResult('fail', LONG)
    await settle(m)
    assert.match(style(), /bottom:\s*688px/, '錨點占滿畫面：長提示上緣停在離頂端 8（800 - 104 - 8），不跑出頂端')
  } finally {
    proto.getBoundingClientRect = real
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
  assert.deepEqual([...files].sort(), ['lib/core/dialog.mjs', 'pages/list/list.html', 'pages/m/m.html', 'parts/cloud-claim.mjs', 'parts/known-peers.mjs', 'parts/phone-frame.mjs'], '底部浮層只在共用對話框的手機版面、手機頁、電腦窄版對話頁的「⋯」選單與用量抽屜、配對雲端抽屜（多了一處就要決定它掛不掛錨點）')
  assert.ok(found.length >= 12, `應有 12 個以上（m.html 九個、窄版「⋯」選單一個、窄版用量抽屜一個、共用對話框一個），實際 ${found.length}`)
  assert.ok(found.some(f => f.file === 'pages/list/list.html' && anchored(f.tag)), '電腦窄版的用量抽屜與手機一樣掛 sheet 錨點')
  assert.ok(found.some(f => f.file === 'parts/phone-frame.mjs' && anchored(f.tag)), '共用「⋯」選單掛 sheet 錨點')
  const bare = found.filter(f => !anchored(f.tag))
  assert.deepEqual(bare.map(f => `${f.file}：${f.tag.slice(0, 90)}`), [], '這些底部浮層沒有 data-toast-anchor="sheet"，手機的提示會壓在它上面')
  assert.ok(found.some(f => f.file === 'lib/core/dialog.mjs' && anchored(f.tag)), '共用對話框的手機版面要有 sheet 錨點')
  assert.match(read('parts/relogin-drawer.mjs'), /<asn-dialog\b[^>]*\blayout="stack"/, '重新登入抽屜（風險最高：整個抽屜都是控制項）要走共用對話框的手機版面，錨點才在')
  assert.ok(found.some(f => f.file === 'parts/cloud-claim.mjs' && anchored(f.tag)), '#3521 配對雲端抽屜（8 格設備碼）要有 sheet 錨點')
})

test('#2604 結構：對話輸入列與終端按鍵列只在手機掛 foot 錨點（電腦的 DOM 不多出屬性）', () => {
  const t = read('lib/chat/chatpane/template.mjs') + read('lib/term/term-key-area.mjs')
  const line = re => t.split('\n').find(l => re.test(l)) ?? ''
  assert.match(line(/class="compose-row"/), /:data-toast-anchor="phone \? 'foot' : null"/, '輸入列：手機才是 foot 錨點')
  assert.match(line(/class="m-term-keys"/), /:data-toast-anchor="phone \? 'foot' : null"/, '終端按鍵列：手機才是 foot 錨點')
  assert.doesNotMatch(t, /(?<![:\w-])data-toast-anchor="foot"/, '對話窗版面不准寫死 foot（電腦也會有）')
  assert.match(t, /data-toast-anchor="chat"|ref="msgs"/, '訊息區的 chat 錨點在 chatpane.mjs，沒搬動')
})

test('#2604 結構：個人頁（手機版面）的「狀態、個人訊息、登出」三處都掛 foot 錨點（程式把它們合成一組），電腦版面（split）沒有', () => {
  const src = read('parts/profile-panel.mjs')
  const [split, stack] = src.split('<template v-else>')
  assert.ok(stack, '找得到手機（stack）版面')
  assert.match(stack, /<label data-toast-anchor="foot">狀態<select/, '狀態、個人訊息、登出是個人頁最下面的一組控制項，提示放在它們上方')
  assert.match(stack, /<label data-toast-anchor="foot">個人訊息<input/)
  assert.match(stack, /<div class="m-logout" data-toast-anchor="foot">/, '登出在表單卡外面，另掛一個（表單卡的框線與間距不動，所以不用一個容器包起來）')
  assert.equal(stack.match(/data-toast-anchor="foot"/g).length, 3, '這一組就是這三處，多掛或少掛都要有意識地改')
  assert.doesNotMatch(split, /data-toast-anchor/, '電腦（split）版面沒有錨點')
})

test('#2604 結構：通知頁底部的去處列是 foot 錨點', () => {
  assert.match(read('parts/notice-page.mjs'), /<ul class="m-notice-go" data-toast-anchor="foot"/)
})

test('#2604 結構：帳號頁底部的控制項是 foot 錨點——設備詳情的改名與移除（#2983 起詳情沒有「關閉」鈕）', () => {
  const detail = read('parts/device-detail.mjs')
  const stack = detail.slice(detail.indexOf('<section class="m-dv-node"'), detail.indexOf('// 「換新電腦」取代卡片共用元件'))
  assert.match(stack, /<div data-toast-anchor="foot">\s*<form class="m-known-edit"[\s\S]*<div class="m-dv-btns m-dv-actions" v-else>/, '詳情最下面的改名表單／動作列包在 foot 錨點裡')
  assert.equal(stack.match(/data-toast-anchor="foot"/g).length, 1)
})

test('#3521 結構：手機帳號頁的帳號卡把設備列（含雲端欄）當 foot 錨點，卡片元件只照殼給的 foot-anchor 掛，電腦的殼不給——卡片變高時提示不蓋到設備列的按鈕', () => {
  const card = read('parts/account-card.mjs')
  const tag = card.slice(card.indexOf('<div class="asn-acct-devs"'), card.indexOf('>', card.indexOf('<div class="asn-acct-devs"')))
  assert.match(tag, /:data-toast-anchor="footAnchor \? 'foot' : null"/)
  assert.match(card, /footAnchor: \{ type: Boolean, default: false \}/)
  assert.match(read('pages/m/m.html'), /<asn-account-card [^>]*\bfoot-anchor\b[^>]*layout="stack"/)
  assert.doesNotMatch(read('lib/settings/settings-panel.mjs'), /foot-anchor/)
})

test('設備與帳號的清單頁底部沒有「關閉」鈕（左上有返回）；帳號分頁底部也沒有要避開的開關（#2923 搬到進階設定的最上面）', () => {
  const html = read('pages/m/m.html')
  const from = html.indexOf(`v-if="acctSw.phase === 'pick' && !acctCur"`), to = html.indexOf(`<template v-else-if="acctSw.phase === 'pick'">`)
  assert.ok(from > 0 && to > from, '找得到清單那一段')
  const list = html.slice(from, to)
  assert.equal(/m-ops-cancel/.test(list), false)
  assert.doesNotMatch(list, /<asn-other-account-auto\b|type="checkbox"/, '帳號分頁最下面沒有開關了；要再放就得掛回 data-toast-anchor="foot"')
  assert.match(html, /<template #claude>\s*(<!--[\s\S]*?-->\s*)?<asn-other-account-auto\b/, '開關是進階設定 Claude 內頁的第一項，離底部的結果提示很遠')
  assert.match(html.slice(0, from), /<asn-phone-head chat back @back="back">/, '左上的返回要留著')
})

test('#2604 結構：data-toast-anchor 的名稱只准是 chat、list、sheet、foot（打錯字就沒有人找得到）', () => {
  const allowed = new Set([...TOAST_AT, ...TOAST_ABOVE])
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
