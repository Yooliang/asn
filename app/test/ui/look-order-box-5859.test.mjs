import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnLookPanel, LOOK_GROUP_ORDER, LOOK_RESET, lookItems } from '../../ui/parts/look-panel.mjs'
import { AsnListRow } from '../../ui/parts/device-list.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settingsCss = read('../../ui/parts/style-settings.css')
const mobileCss = read('../../ui/themes/base/mobile.css')
const values = groupDim => ({ skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'none', groupDim, groupPicked: true, groupOrder: [] })
const mountLook = (layout, skin, groupDim) => mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin, layout, values: { ...values(groupDim), skin } })
const rulesOf = (css, sel) => css.split('\n').map(l => l.trim()).filter(l => l.split('{')[0].split(',').includes(sel)).map(l => l.slice(l.indexOf('{')))

const CASES = [
  { layout: 'split', list: 'ul.dv-list', row: 'li.dv-row.dv-plain', groupDim: 'status', labels: ['未讀', '忙碌', '活躍', '閒置', '離線', '已封存'] },
  { layout: 'stack', list: 'ul.m-dv-list', row: 'li.m-dv-row.m-dv-plain', groupDim: 'status', labels: ['未讀', '群組對話', '忙碌', '活躍', '閒置', '離線', '已封存'] },
]

for (const c of CASES) {
  for (const skin of ['aero', 'modern', 'line']) {
    test(`#5859 組的先後（${c.layout}／${skin}）：各組放進同一個列框，一列一個名稱加上下兩鈕，還原預設在框外下方`, () => {
      const m = mountLook(c.layout, skin, c.groupDim)
      try {
        const opt = m.findAll('.asn-look-opt').find(e => e.querySelector('.asn-look-opt-lab')?.textContent === LOOK_GROUP_ORDER)
        assert.ok(opt, '有組的先後這一列')
        const boxes = opt.querySelectorAll('.asn-look-order > ul')
        assert.equal(boxes.length, 1, '只有一個框')
        const box = boxes[0]
        assert.ok(box.matches(c.list), `框是設備列表同款的 ${c.list}`)
        assert.equal(box.getAttribute('aria-label'), LOOK_GROUP_ORDER)
        const rows = [...box.children]
        assert.ok(rows.every(r => r.matches(`${c.row}.asn-look-order-row`)), '框裡每個子項都是設備列表的列')
        assert.deepEqual(rows.map(r => r.querySelector('span').textContent), c.labels)
        for (const r of rows) {
          const btns = [...r.querySelectorAll(':scope > .asn-actions > button')]
          assert.deepEqual(btns.map(b => b.textContent.trim()), ['↑', '↓'], '每列右側一組上下兩鈕')
        }
        assert.equal(m.findAll('.asn-look-order-row').length, c.labels.length, '框外沒有別的組列')
        const reset = m.findAll('.asn-look-reset').find(e => e.textContent.includes(LOOK_RESET))
        assert.ok(reset, '有還原預設')
        assert.equal(box.contains(reset), false, '還原預設不在框裡')
        assert.ok(opt.compareDocumentPosition(reset) & 4, '還原預設在框的下方')
      } finally { m.unmount() }
    })
  }
}

test('#5859 組的先後的列用設備頁同一個列元件 AsnListRow，不另寫一份列樣式', () => {
  assert.equal(AsnLookPanel.components.AsnListRow, AsnListRow)
  assert.match(AsnLookPanel.template, /<ul :class="\[narrow \? 'm-dv-list' : 'dv-list', 'asn-look-order-list'\]"/)
  assert.match(AsnLookPanel.template, /<asn-list-row v-for="\(r, i\) in orderRows" :key="r\.key" :layout="layout" class="asn-look-order-row">/)
  assert.deepEqual(rulesOf(settingsCss, '.asn-look-order-row'), [], '列不再有自己的排版規則')
  assert.deepEqual(rulesOf(settingsCss, '.asn-look-order-list'), [], '框不再有自己的邊框規則')
})

test('#5859 列與列之間有分割線，最後一列沒有：寬窄兩版都靠設備列表的列框規則', () => {
  assert.ok(rulesOf(settingsCss, '.dv-list').some(r => /border-width:1px;border-style:solid/.test(r)), '寬版框有外框')
  assert.ok(rulesOf(settingsCss, '.dv-row').some(r => /border-bottom-width:1px;border-bottom-style:solid/.test(r)), '寬版列有底線')
  assert.ok(rulesOf(settingsCss, '.dv-row:last-child').some(r => /border-bottom:0/.test(r)))
  assert.ok(rulesOf(mobileCss, '.m-dv-list').some(r => /border:1px solid var\(--line\)/.test(r)), '窄版框有外框')
  assert.ok(rulesOf(mobileCss, '.m-dv-row').some(r => /border-bottom:1px solid var\(--line\)/.test(r)), '窄版列有底線')
  assert.ok(rulesOf(mobileCss, '.m-dv-row:last-child').some(r => /border-bottom:0/.test(r)))
  assert.ok(rulesOf(settingsCss, '.dv-plain>.asn-actions').some(r => /flex:none/.test(r)), '寬版上下鈕那組不被壓縮')
  assert.ok(rulesOf(mobileCss, '.m-dv-plain>.asn-actions').some(r => /align-self:center;margin:0 var\(--sp-3\) 0 var\(--sp-2\)/.test(r)), '窄版上下鈕那組跟設備列的右側控制項同樣留邊')
})

test('#5859 組的先後的標題跟預覽標題一樣靠上，框撐滿右欄', () => {
  const m = mountLook('split', 'aero', 'status')
  try {
    const opt = m.findAll('.asn-look-opt').find(e => e.querySelector('.asn-look-opt-lab')?.textContent === LOOK_GROUP_ORDER)
    assert.equal(opt.classList.contains('is-top'), true)
  } finally { m.unmount() }
  const top = rulesOf(settingsCss, '.asn-look-opt.is-top')
  assert.deepEqual(top, rulesOf(settingsCss, '.asn-look-prev').filter(r => /align-items:start/.test(r)), '跟預覽同一條規則')
  assert.match(top[0], /align-items:start;padding-top:var\(--sp-2\)/)
  const order = rulesOf(settingsCss, '.asn-look-order')
  assert.equal(order.length, 1)
  assert.ok(!/justify-self/.test(order[0]), '框不再縮成內容寬，跟其他列一樣撐滿右欄')
})
