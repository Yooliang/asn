import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountComponent } from '../helpers/render.mjs'
import { AsnPhoneTabs } from '../../ui/parts/phone-frame.mjs'
import { narrowOnlySettingKeys, narrowPageTitle } from '../../ui/lib/roster/narrow-settings.mjs'
import { TABS } from '../../ui/lib/mobile/mobile.mjs'
import { hasIcon, tabIcon } from '../../ui/lib/chat/line-icons.mjs'
import { narrowPhoneIcon } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { PAGE_TAB } from '../../ui/lib/mobile/mobile-fourth.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const SHEETS = ['themes/base/mobile.css', 'themes/shared/skin-common.css', 'themes/line/line.css', 'themes/modern/modern.css', 'parts/style-shell.css']
const sheet = f => fs.readFileSync(path.join(UI, f), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

function rules(file) {
  const out = []
  for (const m of sheet(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = Object.fromEntries(m[2].split(';').map(d => d.split(/:(.*)/s).map(x => x.trim())).filter(d => d[0] && d[1] !== undefined))
    for (const sel of m[1].split(',')) out.push({ file, sel: sel.trim().replace(/^.*\}\s*/, '').replace(/\s+/g, ' '), decls })
  }
  return out
}

const all = SHEETS.flatMap(rules)
const declsOf = sel => Object.assign({}, ...all.filter(r => r.sel === sel).map(r => r.decls))
const touching = re => all.filter(r => re.test(r.sel))

test('第四格借用時的分頁字（#3182）：標題單行、過長用省略號，由樣式規則保證，不靠字寬估算', () => {
  const label = declsOf('.m-tabs button > span')
  assert.equal(label['white-space'], 'nowrap', '分頁字要單行，不准折成兩行（雯在內容寬 360 看到「提醒與聲／音」）')
  assert.equal(label.overflow, 'hidden')
  assert.equal(label['text-overflow'], 'ellipsis')
  assert.equal(label['min-width'], '0', '沒有 min-width:0，flex 子項不肯縮到比字還窄，省略號永遠不會出現')
  assert.equal(label['max-width'], '100%')
})

test('分頁按鈕是橫排的 flex、可以縮到比內容窄；圖示不縮（不然會被擠出膠囊）', () => {
  const btn = declsOf('.m-tabs button')
  assert.equal(btn.display, 'flex')
  assert.equal(btn['min-width'], '0')
  assert.equal(btn['align-items'], 'center')
  assert.equal(btn['justify-content'], 'center')
  assert.equal(declsOf('.m-tabs .m-tab-ic').flex, 'none', '圖示要 flex:none，字太長時被擠扁、擠出膠囊的是圖示（#3182）')
})

test('沒有任何後面的樣式把分頁字改回可折行、把圖示改回可縮', () => {
  for (const r of touching(/\.m-tabs\b.*(span|m-tab-ic|button)$/)) {
    assert.ok(!['normal', 'pre-wrap', 'pre-line', 'break-spaces'].includes(r.decls['white-space']), `${r.file} 的 ${r.sel} 把 white-space 改回可折行`)
    assert.ok(!/^(visible|auto|scroll)$/.test(r.decls.overflow || ''), `${r.file} 的 ${r.sel} 讓分頁字溢出`)
    assert.ok(!/^(clip|unset|initial)$/.test(r.decls['text-overflow'] || ''), `${r.file} 的 ${r.sel} 拿掉省略號`)
    if (/m-tab-ic/.test(r.sel)) assert.ok(!r.decls['flex-shrink'] && (!r.decls.flex || r.decls.flex === 'none'), `${r.file} 的 ${r.sel} 把圖示改回可縮`)
  }
})

test('電腦窄版與手機是同一份分頁列：list.html 與 m.html 都掛 asn-phone-tabs，不另畫第二份', () => {
  const read = p => fs.readFileSync(path.join(UI, p), 'utf8')
  assert.match(read('pages/list/list.html'), /<asn-phone-tabs /)
  assert.ok(!/class="m-tabs"/.test(read('pages/list/list.html')))
})

test('真的設定頁標題掛到第四格：每個都有圖示、字，按鈕帶全名（字被省略時滑過看得到）', () => {
  const titles = [...new Set([...narrowOnlySettingKeys(), 'notify', 'window'].map(cat => narrowPageTitle({ kind: 'setting', cat }, { phone: false })))].filter(Boolean)
  assert.ok(titles.includes('提醒與聲音') && titles.includes('視窗與系統匣'), `雯看到折行的兩個標題要在真資料裡：${titles.join('、')}`)
  for (const title of titles) {
    const m = mountComponent(AsnPhoneTabs, { tabs: TABS, cur: TABS[3], labelOf: t => (t === TABS[3] ? title : t), iconOf: tabIcon })
    try {
      const btn = m.findAll('button[role="tab"]')[3]
      assert.equal(btn.getAttribute('title'), title)
      assert.equal(btn.querySelector('span').textContent, title)
      assert.ok(btn.querySelector('.m-tab-ic'), '第四格要有圖示')
    } finally { m.unmount?.() }
  }
})

test('電腦才有的設定分類借用第四格時也有圖示（#3182：視窗與系統匣、啟動設定、用量）', () => {
  const keys = narrowOnlySettingKeys()
  assert.ok(['window', 'launch', 'usage'].every(k => keys.includes(k)), keys.join('、'))
  for (const cat of keys) assert.ok(hasIcon(narrowPhoneIcon(PAGE_TAB, { kind: 'setting', cat }, 'devices')), `${cat} 借用第四格沒有圖示`)
})

test('有膠囊的外觀，分頁按鈕的左右內距不小於膠囊內縮（#3182：「視窗與系統匣」露出膠囊）', () => {
  const inset = parseFloat(declsOf(':root[data-skin="modern"] .m-ind')['border-left-width'])
  assert.ok(inset > 0)
  const [, side] = declsOf(':root[data-skin="modern"] .shell.narrow-frame .m-tabs button').padding.split(/\s+/)
  assert.ok(parseFloat({ 'var(--sp-1)': '4px', 'var(--sp-2)': '8px', 'var(--sp-3)': '12px', 'var(--sp-4)': '16px', 'var(--sp-5)': '24px' }[side] ?? side) >= inset, `左右內距 ${side} 小於膠囊內縮 ${inset}px`)
  assert.equal(declsOf('.shell.narrow-frame .m-tabs button').padding, undefined, '沒有膠囊的復古 Aero 與 LINE 不加內距，不然原本完整的字會被截')
})
