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
  assert.deepEqual(unregistered.filter(k => k.includes('fake.html')).sort(), fake.map(i => i.key).sort(), '加一處假 title 與一處假 contextmenu，未登記要紅')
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
  assert.deepEqual(kinds('ui/x.mjs', '<asn-account-action v-bind="reloginAttrs(b.label)"></asn-account-action>'), [], '確認框屬性包不是長按綁定，不登記成右鍵')
  assert.deepEqual(kinds('ui/x.mjs', 'const menuBindOf = id => ({ onContextmenu: e => open(id, e) })\n<li v-bind="menuBindOf(id)"></li>'), ['contextmenu', 'contextmenu'], '名字不含 press/hold，但同檔定義回 onContextmenu，定義與綁定兩處都抓得到')
  assert.deepEqual(scanTouchText('ui/x.html', "<li v-bind='holdOf(id)'></li>").map(i => i.anchor), ['v-bind="holdOf(id)"'], '單引號 v-bind 錨點要留函式呼叫全文')
  assert.deepEqual(kinds('ui/x.html', '<li v-bind="placeholderAttrs(id)"></li><li v-bind="expressAttrs(id)"></li>'), [], 'placeholder/express 只是子字串含 hold/press，不算長按綁定')
  assert.deepEqual(kinds('ui/x.mjs', 'const reloginAttrs = x => ({ title: x })\nconst other = () => ({ onContextmenu: e => open() })\n<asn-account-action v-bind="reloginAttrs(b)"></asn-account-action>'), ['contextmenu'], '相鄰函式的 onContextmenu 不算 reloginAttrs 的，只登記定義那一處')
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

test('#3184 分類前提：actionbar 五格 reason 標待補，device-list 寬版與分頁的排序已改指標事件、不再登記 HTML5 拖曳', () => {
  for (const slot of ['slot.call', 'slot.window', 'slot.model', 'slot.subs', 'slot.tasks']) {
    const item = golden.items.find(i => i.file.endsWith('actionbar.mjs') && i.anchor.includes(slot) && i.anchor.includes('class="abtn"'))
    assert.ok(item, `actionbar ${slot} 要登記`)
    assert.equal(item.status, '待補', `actionbar ${slot} reason 只在 title 要標待補`)
  }
  assert.deepEqual(golden.items.filter(i => i.file === 'ui/parts/device-list.mjs' && i.kind === 'drag'), [], 'device-list 沒有 HTML5 拖曳')
  assert.deepEqual(golden.items.filter(i => i.file === 'ui/pages/list/list.html' && i.kind === 'drag' && /drag|drop/.test(i.anchor)), [], 'list.html 沒有 HTML5 拖曳')
  const titleOnly = [
    ['ui/lib/chat/chatpane/template.mjs', '<att-photo title="photoTitle(p)">', 2],
    ['ui/lib/photo/att-photo.mjs', 'title="title"', 1],
    ['ui/lib/chat/chatpane/template.mjs', 'pv-name', 1],
    ['ui/pages/list/list.html', 'class="ttab"', 1],
  ]
  for (const [file, anchor, count] of titleOnly) {
    const found = golden.items.filter(i => i.file === file && i.anchor.includes(anchor))
    assert.equal(found.length, count, `${file} ${anchor} 要登記 ${count} 項`)
    assert.ok(found.every(i => i.status === '待補'), `${file} ${anchor} 的資訊只在 title，要標待補`)
  }
})

const whyIdExpr = expr => (/^'[^'\s]+'( \+ [A-Za-z_$][\w$.]*)?$/.test(expr) ? expr : null)
const describedWhy = line => {
  const described = [...line.matchAll(/(?:^|\s)(:?)aria-describedby="([^"]*)"/g)]
  const smalls = [...line.matchAll(/<small class="asn-why" (:?)id="([^"]*)"/g)]
  if (described.length !== 1 || smalls.length !== 1) return null
  const [, colon, value] = described[0]
  const ternary = colon ? value.match(/^([A-Za-z_$][\w$.]*) \? null : (.+)$/) : null
  if (colon && !ternary) return null
  const target = colon ? ternary[2] : `'${value}'`
  const own = smalls[0][1] ? smalls[0][2] : `'${smalls[0][2]}'`
  if (!whyIdExpr(target) || !whyIdExpr(own)) return null
  return { cond: colon ? ternary[1] : null, target, own }
}

test('#3184 變灰說明前提：夥伴與群組選單、任務停止鈕的原因都有可見小字', () => {
  const list = fs.readFileSync(path.join(root, 'ui', 'pages', 'list', 'list.html'), 'utf8')
  const staticIds = []
  const expectedCond = { 'buddyPin.why': 'buddyPin.ok', 'it.reason': 'it.ok', 'roomPin.why': 'roomPin.ok' }
  for (const title of ['buddyModelItem.reason', 'buddyModelWhy', 'buddyPin.why', 'it.reason', 'roomPin.why']) {
    const lines = list.split('\n').filter(l => l.includes(`:title="${title}"`))
    assert.equal(lines.length, 1, `list.html title=${title} 要恰好一列，實際 ${lines.length} 列`)
    const why = describedWhy(lines[0])
    assert.ok(why, `list.html ${title} 的 aria-describedby 與 asn-why 要各恰好一個且寫法認得出來`)
    assert.equal(why.target, why.own, `list.html ${title} 的 aria-describedby 指到 ${why.target}，同一列 asn-why 的 id 是 ${why.own}`)
    assert.equal(why.cond, expectedCond[title] ?? null, `list.html ${title} 的 describedby 條件要是 ${expectedCond[title] ?? '無條件'}，實際 ${why.cond}`)
    if (!why.own.includes(' + ')) staticIds.push(why.own)
    const item = golden.items.find(i => i.file === 'ui/pages/list/list.html' && i.anchor.includes(`title="${title}"`))
    assert.equal(item?.status, '變灰說明', `list.html ${title} 標變灰說明`)
    assert.equal(item?.test, 'test/ui/touch-inventory-3184.test.mjs', `list.html ${title} 的對應測試是這支`)
  }
  const duplicated = staticIds.filter((id, i) => staticIds.indexOf(id) !== i)
  assert.ok(duplicated.every(id => id === "'buddy-why-model'"), `五列靜態 id 只有 buddy-why-model 可以重複，實際重複 ${duplicated}`)
  for (const id of new Set(staticIds)) {
    const bare = id.slice(1, -1)
    assert.equal(list.split(`id="${bare}"`).length - 1, staticIds.filter(x => x === id).length, `list.html 全檔 id="${bare}" 的處數要跟五列裡的一樣，別處不准再用`)
  }
  const rows = list.split('\n')
  const modelAt = rows.findIndex(l => l.includes(':title="buddyModelWhy"'))
  assert.ok(rows[modelAt - 1]?.includes(`<li v-if="it.key === 'model' && !buddyModelOp" class="model-sub">`), 'buddyModelWhy 那列要緊接在 !buddyModelOp 的 li 裡')
  assert.ok(rows[modelAt + 2]?.includes(`<li v-else-if="it.key === 'model'">`) && rows[modelAt + 2].includes(':title="buddyModelItem.reason"'), 'buddyModelItem 那列要在相鄰的 v-else-if li 裡，兩列不能同時出現')
  const tree = fs.readFileSync(path.join(root, 'ui', 'lib', 'tasks', 'task-tree-view.mjs'), 'utf8')
  assert.ok(tree.includes('<asn-note class="tm-reason" v-if="!node.viewOnly && !node.canStop && node.why">{{ node.why }}</asn-note>'), '任務停止鈕不能按的原因要有可見小字 tm-why')
  const stop = golden.items.find(i => i.anchor.includes('class="tm-stop"'))
  assert.equal(stop?.status, '變灰說明', 'tm-stop 標變灰說明')
  assert.equal(stop?.test, 'test/ui/touch-inventory-3184.test.mjs', 'tm-stop 的對應測試是這支')
})

test('#3184 變灰說明指錯列抓得到：指到別列、分支反寫、串接不同、認不出的寫法都不放行', () => {
  const row = (described, small) => `<button ${described} :title="x"><small class="asn-why" ${small}>原因</small></button>`
  assert.deepEqual(describedWhy(row('aria-describedby="buddy-why-console"', 'id="buddy-why-console"')), { cond: null, target: "'buddy-why-console'", own: "'buddy-why-console'" })
  const wrong = describedWhy(row('aria-describedby="buddy-why-pin"', 'id="buddy-why-console"'))
  assert.notEqual(wrong.target, wrong.own, '指到別列真實存在的 id 要抓得到')
  assert.equal(describedWhy(row(`:aria-describedby="roomPin.ok ? 'room-why-pin' : null"`, 'id="room-why-pin"')), null, '三元分支反寫不放行')
  const joined = describedWhy(row(`:aria-describedby="it.ok ? null : 'buddy-why-' + it.key"`, `:id="'buddy-why-' + it.label"`))
  assert.notEqual(joined.target, joined.own, '前綴相同但串接不同要抓得到')
  assert.equal(describedWhy(row(':aria-describedby="whyId"', 'id="buddy-why-pin"')), null, '變數寫法認不出來就紅')
  assert.equal(describedWhy(row('aria-describedby="buddy-why-pin buddy-why-model"', 'id="buddy-why-pin"')), null, 'id 清單不放行')
  assert.equal(describedWhy(row('aria-describedby="buddy-why-pin" aria-describedby="buddy-why-pin"', 'id="buddy-why-pin"')), null, '兩個 describedby 不放行')
  assert.equal(describedWhy(row(`:aria-describedby="!roomPin.ok ? null : 'room-why-pin'"`, 'id="room-why-pin"')), null, '條件取反不放行')
  assert.equal(describedWhy(row(`:aria-describedby="a ? 'other' : b ? null : 'room-why-pin'"`, 'id="room-why-pin"')), null, '巢狀三元不放行')
  assert.equal(describedWhy(row(':aria-describedby="roomPin.ok ? null : whyId"', 'id="room-why-pin"')), null, '三元目標是變數不放行')
})

test('#3184 比對邏輯：未登記與過期各自抓得到，沒變是綠', () => {
  const base = [{ key: 'title|ui/a.mjs|<span title="x">' }]
  assert.deepEqual(compareTouchInventory(base, base), { unregistered: [], stale: [] })
  assert.deepEqual(compareTouchInventory(base, [...base, { key: 'hover|ui/b.css|.a:hover .tip' }]).unregistered, ['hover|ui/b.css|.a:hover .tip'])
  assert.deepEqual(compareTouchInventory(base, []).stale, ['title|ui/a.mjs|<span title="x">'])
})
