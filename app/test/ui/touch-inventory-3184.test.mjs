import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOUCH_KINDS, TOUCH_STATUSES, scanTouchText, scanTouchUi, compareTouchInventory } from '../helpers/touch-inventory-scan.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const golden = JSON.parse(fs.readFileSync(path.join(root, 'test', 'golden', 'touch-inventory.json'), 'utf8'))
const scan = scanTouchUi(root)

test('#3184 前提：真的掃到寬版四類操作，基準不是空的', () => {
  assert.ok(scan.files.length > 100, `只掃到 ${scan.files.length} 個檔案`)
  assert.ok(scan.files.includes('ui/pages/list/list.html'), '沒掃到寬版清單頁')
  assert.ok(!scan.files.some(f => f.startsWith('ui/pages/m/')), '手機窄版不該進寬版盤點')
  for (const kind of TOUCH_KINDS) {
    assert.ok(scan.items.some(i => i.kind === kind), `掃不到 ${kind}`)
    assert.ok(golden.items.some(i => i.kind === kind), `基準沒有 ${kind}`)
  }
  assert.ok(golden.items.some(i => i.anchor.includes('auxclick')), '基準要含中鍵操作')
  assert.ok(golden.items.some(i => i.anchor.includes('PressOf')), '基準要含長按綁定的右鍵選單')
})

test('#3184 守門：掃到未登記就紅，登記過期也紅', () => {
  const { unregistered, stale } = compareTouchInventory(golden.items, scan.items)
  assert.deepEqual(unregistered, [], '這些寬版右鍵/hover/title/拖曳中鍵操作還沒登記進 test/golden/touch-inventory.json，逐項標已有觸控替代、變灰說明、例外或待補')
  assert.deepEqual(stale, [], '這些登記已經對不上程式（過期），請更新或移除 test/golden/touch-inventory.json 的對應項')
})

test('#3184 基準每項都有合法狀態、說明與存在的對應測試，待補要掛 #3184', () => {
  const keys = golden.items.map(i => i.key)
  assert.deepEqual(keys, [...keys].sort(), '基準要排序')
  assert.equal(new Set(keys).size, keys.length, '基準不准重複登記')
  for (const item of golden.items) {
    assert.ok(TOUCH_KINDS.includes(item.kind), `${item.key} 種類不合法`)
    assert.ok(TOUCH_STATUSES.includes(item.status), `${item.key} 狀態不合法：${item.status}`)
    assert.ok(item.note?.length >= 8, `${item.key} 要寫說明`)
    assert.ok(item.test && fs.existsSync(path.join(root, item.test)), `${item.key} 對應測試不存在：${item.test}`)
    if (item.status === '待補') assert.ok(item.note.includes('#3184'), `${item.key} 待補要掛 #3184`)
    assert.equal(item.key.replace(/#\d+$/, ''), `${item.kind}|${item.file}|${item.anchor}`, `${item.key} 鍵與內容對不上`)
  }
})

test('#3184 掃描規則：假 title 與假 contextmenu 未登記抓得到，有替代寫法的抓不到', () => {
  const fake = scanTouchText('ui/pages/list/fake.html', '<button :title="tip">圖示</button>\n<div @contextmenu="openMenu"></div>')
  assert.deepEqual(fake.map(i => i.kind).sort(), ['contextmenu', 'title'])
  const { unregistered } = compareTouchInventory(golden.items, [...scan.items, ...fake])
  assert.equal(unregistered.length, 2, '加一處假 title 與一處假 contextmenu，未登記要紅')
  assert.deepEqual(scanTouchText('ui/x.mjs', '<button :title="tip" :aria-label="tip">圖示</button>'), [], 'title 與 aria-label 表達式相同才排除')
  assert.equal(scanTouchText('ui/x.mjs', '<button :title="reason" aria-label="通話">圖示</button>').length, 1, 'title 與 aria-label 不同要登記')
  assert.equal(scanTouchText('ui/x.mjs', '<asn-dialog :title="heading"></asn-dialog>').length, 1, '非 asn-button 元件 title 穿透也要登記')
  assert.deepEqual(scanTouchText('ui/x.css', '.a:hover{color:red}'), [], '只換顏色的 hover 不算 hover 顯示')
  assert.equal(scanTouchText('ui/x.css', '.a:hover .tip{display:block}').length, 1, 'hover 揭露內容要登記')
  assert.deepEqual(scanTouchText('ui/x.html', '<img draggable="false">'), [], 'draggable=false 不是拖曳操作')
  assert.equal(scanTouchText('ui/x.html', '<div draggable="true" @auxclick.middle="close"></div>').length, 2, '拖曳與中鍵都要登記')
})

test('#3184 掃描變異寫法：換一種寫法一樣抓得到', () => {
  const kinds = (file, text) => scanTouchText(file, text).map(i => i.kind)
  assert.deepEqual(kinds('ui/x.mjs', '<div v-on:contextmenu="openMenu"></div>'), ['contextmenu'], 'v-on:contextmenu')
  assert.deepEqual(kinds('ui/x.mjs', 'el.addEventListener("contextmenu", openMenu)'), ['contextmenu'], 'addEventListener 雙引號 contextmenu')
  assert.deepEqual(kinds('ui/x.mjs', 'blockContextMenu(el)'), ['contextmenu'], 'blockContextMenu 非 document 參數')
  assert.deepEqual(kinds('ui/x.html', '<li v-bind="holdOf(id)"></li>'), ['contextmenu'], '非 *PressOf 命名的長按綁定')
  assert.deepEqual(kinds('ui/x.mjs', "<button title='提示'>圖示</button>"), ['title'], 'title 單引號')
  assert.deepEqual(kinds('ui/x.mjs', '<button v-bind:title="tip">圖示</button>'), ['title'], 'v-bind:title')
  assert.deepEqual(kinds('ui/x.mjs', '<button :title = "tip">圖示</button>'), ['title'], 'title 等號帶空格')
  assert.deepEqual(kinds('ui/x.mjs', '<asn-foo :title="tip"></asn-foo>'), ['title'], '非 asn-button 穿透')
  assert.deepEqual(kinds('ui/x.mjs', "<div @mouseenter='hold'></div>"), ['hover'], '@mouseenter 單引號')
  assert.deepEqual(kinds('ui/x.mjs', 'h({ onMouseenter: hold })'), ['hover'], 'onMouseenter')
  assert.deepEqual(kinds('ui/x.mjs', "el.addEventListener('mouseenter', hold)"), ['hover'], 'addEventListener mouseenter')
  assert.deepEqual(kinds('ui/x.css', '.a:hover .tip{transform:translateY(0)}'), ['hover'], 'CSS transform 揭露')
  assert.deepEqual(kinds('ui/x.css', '.a:hover .tip{max-height:120px}'), ['hover'], 'CSS max-height 揭露')
  assert.deepEqual(kinds('ui/x.mjs', 'const css = `.a:hover .tip{display:block}`'), ['hover'], '.mjs 內嵌樣式 :hover')
  assert.deepEqual(kinds('ui/x.mjs', '<div @dragenter="over"></div>'), ['drag'], '@dragenter')
  assert.deepEqual(kinds('ui/x.mjs', '<div @dragleave="leave"></div>'), ['drag'], '@dragleave')
  assert.deepEqual(kinds('ui/x.mjs', 'h({ onDrop: drop })'), ['drag'], 'onDrop')
  assert.deepEqual(kinds('ui/x.html', '<div draggable></div>'), ['drag'], '裸 draggable')
  assert.deepEqual(kinds('ui/x.html', '<div @auxclick="close"></div>'), ['drag'], 'auxclick')
  assert.deepEqual(kinds('ui/x.html', '<div @auxclick.middle.prevent></div>'), ['drag'], '裸 auxclick 無值')
})

test('#3184 分類前提：actionbar 五格 reason 與 device-list 寬版拖曳都標待補', () => {
  for (const slot of ['slot.call', 'slot.window', 'slot.model', 'slot.subs', 'slot.tasks']) {
    const item = golden.items.find(i => i.file.endsWith('actionbar.mjs') && i.anchor.includes(slot) && i.anchor.includes('class="abtn"'))
    assert.ok(item, `actionbar ${slot} 要登記`)
    assert.equal(item.status, '待補', `actionbar ${slot} reason 只在 title 要標待補`)
  }
  const deviceDrag = golden.items.filter(i => i.file === 'ui/parts/device-list.mjs' && i.kind === 'drag')
  assert.equal(deviceDrag.length, 5, 'device-list 拖曳共五項')
  assert.ok(deviceDrag.every(i => i.status === '待補'), '寬版 split 只有 HTML5 draggable，五項都標待補')
})

test('#3184 比對邏輯：未登記與過期各自抓得到，沒變是綠', () => {
  const base = [{ key: 'title|ui/a.mjs|<span title="x">' }]
  assert.deepEqual(compareTouchInventory(base, base), { unregistered: [], stale: [] })
  assert.deepEqual(compareTouchInventory(base, [...base, { key: 'hover|ui/b.css|.a:hover .tip' }]).unregistered, ['hover|ui/b.css|.a:hover .tip'])
  assert.deepEqual(compareTouchInventory(base, []).stale, ['title|ui/a.mjs|<span title="x">'])
})
