import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { encodePng } from '../smoke/shots/ui-shots-lib.mjs'
import { colorChanges, elementsInBox, explainRow } from '../smoke/shots/ui-shots-explain.mjs'

const make = (w, h, fn) => { const data = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(fn(x, y), (y * w + x) * 4); return { width: w, height: h, data } }
const WHITE = [255, 255, 255, 255], RED = [200, 0, 0, 255]
const LINES = [
  'div @0,0 20x10 | display=block',
  'span @5,4 3x2 "設定" | color=rgb(0, 0, 0)',
  'b @15,0 2x2 "遠" | f-weight=700',
]

test('#4306 探針沒走完：log 印出新版與基準探針的原文', () => {
  const out = explainRow({ name: 'list-notice-narrow', newProbe: '電腦版通知頁籤檢查：通知頁籤的未讀數應是 4，實際：沒有', baseProbe: '電腦版通知頁籤檢查：上方沒有「通知」分頁' })
  assert.ok(out.some(l => l.includes('新版探針沒走完') && l.includes('通知頁籤的未讀數應是 4，實際：沒有')), out.join('\n'))
  assert.ok(out.some(l => l.includes('基準探針沒走完') && l.includes('上方沒有「通知」分頁')), out.join('\n'))
})

test('#4306 測試程序出錯與頁面備註也印出原文', () => {
  const out = explainRow({ name: 'x', error: '新版 沒有掛上：逾時 15000ms', note: '頁面錯誤 1 筆：TypeError: a is undefined' })
  assert.ok(out.includes('原因：新版 沒有掛上：逾時 15000ms'), out.join('\n'))
  assert.ok(out.includes('備註：頁面錯誤 1 筆：TypeError: a is undefined'), out.join('\n'))
})

test('#4306 有像素差：印出差異像素數、佔比、外框、顏色變化與兩邊外框內的元素', () => {
  const a = make(20, 10, () => WHITE)
  const b = make(20, 10, (x, y) => x >= 5 && x < 8 && y >= 4 && y < 6 ? RED : WHITE)
  const out = explainRow({ name: 'list-narrow-fourth', pixel: { diff: 6 } }, { base: { png: encodePng(a), lines: LINES }, next: { png: encodePng(b), lines: LINES } })
  const text = out.join('\n')
  assert.match(text, /像素差：6 個（佔 3\.000%），最大色差 255，外框 x=5 y=4 寬=3 高=2/)
  assert.match(text, /255,255,255,255 → 200,0,0,255（6 個）/)
  assert.match(text, /基準外框內的元素：span @5,4 3x2 "設定"；div @0,0 20x10/)
  assert.match(text, /新版外框內的元素：span @5,4 3x2 "設定"/)
  assert.doesNotMatch(text, /"遠"/, '外框外的元素不該列出')
})

test('#4306 尺寸不同、少一邊截圖、結構差異都說得出原因', () => {
  const a = make(4, 4, () => WHITE), b = make(4, 5, () => WHITE)
  assert.ok(explainRow({ name: 'x' }, { base: { png: encodePng(a) }, next: { png: encodePng(b) } }).includes('尺寸不同：4x4 對 4x5'))
  assert.ok(explainRow({ name: 'x' }, { base: { png: encodePng(a) }, next: {} }).some(l => l.includes('新版沒有截圖')))
  const out = explainRow({ name: 'x', structDiff: 2 }, { base: { png: encodePng(a), lines: ['div @0,0 4x4', 'span @1,1 1x1 "舊"'] }, next: { png: encodePng(a), lines: ['div @0,0 4x4', 'span @1,1 1x1 "新"'] } })
  assert.ok(out.includes('結構差異 2 行：') && out.includes('  - span @1,1 1x1 "舊"') && out.includes('  + span @1,1 1x1 "新"'), out.join('\n'))
})

test('#4306 外框內元素依面積由小到大、最多四個；寬或高為 0 的元素也對得到', () => {
  const lines = ['div @0,0 100x100', 'p @10,10 50x50', 'i @12,12 0x5', 'em @11,11 4x4', 'a @13,13 2x2', 'u @200,200 1x1']
  assert.deepEqual(elementsInBox(lines, { minX: 12, maxX: 14, minY: 12, maxY: 14 }), ['i @12,12 0x5', 'a @13,13 2x2', 'em @11,11 4x4', 'p @10,10 50x50'])
  assert.deepEqual(elementsInBox(null, { minX: 0, maxX: 1, minY: 0, maxY: 1 }), [])
  assert.deepEqual(colorChanges(make(2, 1, () => WHITE), make(2, 1, x => x ? RED : WHITE)), ['255,255,255,255 → 200,0,0,255（1 個）'])
})

test('#4306 比對主程式：沒通過或有差異像素的情境，把 explainRow 的每一行印進 log', () => {
  const src = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(src, /import \{ explainRow \} from '\.\/ui-shots-explain\.mjs'/)
  assert.match(src, /if \(st !== 'ok' \|\| row\.pixel\?\.diff\) for \(const line of explainRow\(row, seen\)\) console\.log\(/)
  assert.match(src, /Object\.assign\(seen, \{ base: a, next: b \}\)/)
})

test('#4306 截圖連拍到連續兩張一樣才用：晚一點才重畫的那一格不會被拍進去；一直在變就留備註', async () => {
  const { captureSettled, settledShotNote } = await import('../smoke/shots/ui-shots-repeat.mjs')
  const seq = (...xs) => { let i = 0; return async () => Buffer.from(xs[Math.min(i++, xs.length - 1)]) }
  const naps = []
  const sleep = async ms => { naps.push(ms) }
  const late = await captureSettled(seq('A', 'B', 'B'), { sleep })
  assert.equal(late.png.toString(), 'B', '要用重畫之後的那一張')
  assert.deepEqual([late.shots, late.settled], [3, true])
  assert.equal(settledShotNote(late), '截圖連拍到第 3 張才不再變')
  const calm = await captureSettled(seq('A', 'A'), { sleep })
  assert.deepEqual([calm.png.toString(), calm.shots, calm.settled, settledShotNote(calm)], ['A', 2, true, ''])
  naps.length = 0
  const busy = await captureSettled(seq('1', '2', '3', '4', '5', '6', '7'), { sleep, max: 4 })
  assert.deepEqual([busy.png.toString(), busy.shots, busy.settled], ['4', 4, false])
  assert.equal(settledShotNote(busy), '截圖連拍 4 張都還在變')
  assert.equal(naps.length, 3, '每兩張之間停一下')
})

test('#4306 比對主程式用連拍穩定後的截圖', () => {
  const src = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(src, /const shot = await captureSettled\(\(\) => capturePng\(S\), \{ sleep \}\)\r?\n\s*res\.png = shot\.png\r?\n\s*if \(settledShotNote\(shot\)\) res\.notes\.push\(settledShotNote\(shot\)\)/)
  assert.doesNotMatch(src, /res\.png = await capturePng\(S\)/)
})

test('#4306 截圖與量測用的瀏覽器關掉部分重畫：同一份程式在 256 像素格線上不會一次全畫、一次只補畫而差 1 色差', async () => {
  const { FIXED_RENDER_ARGS } = await import('../smoke/lib/cdp-lib.mjs')
  assert.ok(FIXED_RENDER_ARGS.includes('--disable-partial-raster'), FIXED_RENDER_ARGS.join(' '))
  assert.ok(FIXED_RENDER_ARGS.includes('--force-device-scale-factor=1') && FIXED_RENDER_ARGS.includes('--font-render-hinting=none'))
  const src = fs.readFileSync(new URL('../smoke/lib/cdp-lib.mjs', import.meta.url), 'utf8')
  assert.match(src, /\.\.\.\(fixedScale \? FIXED_RENDER_ARGS : \[\]\)/)
  const shots = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(shots, /launch: \{ fixedScale: true, detailed: true \}/)
})

test('#4306 截圖與量測用的分頁一律當作有焦點：輸入框會不會拿到焦點不再看無頭瀏覽器這次有沒有給分頁焦點', async () => {
  const { emulateReproducible } = await import('../smoke/lib/cdp-lib.mjs')
  const calls = []
  await emulateReproducible(async (method, params) => { calls.push([method, params]) })
  assert.deepEqual(calls.find(([m]) => m === 'Emulation.setFocusEmulationEnabled'), ['Emulation.setFocusEmulationEnabled', { enabled: true }])
  assert.ok(calls.some(([m]) => m === 'Emulation.setTimezoneOverride') && calls.some(([m]) => m === 'Emulation.setEmulatedMedia'))
})

test('#4306 窄版左右滑情境拖之前先讓隔壁對話頁的輸入框失去焦點：LINE 外觀的工具鈕不再一次收成「＞」、一次展開', async () => {
  const { default: width390 } = await import('../smoke/probes/width390.mjs')
  const src = width390.source({ width390: 'swipe' })
  const start = src.indexOf("tabOf('list')?.click()")
  const blur = src.indexOf('document.activeElement?.blur?.()', start)
  const typing = src.indexOf("!q('.compose-main.lc-typing')", start)
  const drag = src.indexOf("el.dispatchEvent(mk('touchstart'", start)
  assert.ok(start >= 0 && drag > start, '找不到左右滑那段')
  assert.ok(blur > start && blur < drag, '拖動前沒有先讓輸入框失去焦點')
  assert.ok(typing > blur && typing < drag, '拖動前沒有等輸入框收起打字狀態')
  const compose = fs.readFileSync(new URL('../../ui/lib/chat/chatpane/pane-compose.mjs', import.meta.url), 'utf8')
  assert.match(compose, /const lcTyping = computed\(\(\) => isLine\.value && !lineRow\.value && \(draft\.value !== '' \|\| \(props\.noBar && composeFocus\.value\)\)/)
})
