import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { dimsToSave, groupItems, loadDims, pageTabs, shownGroupDim, withGroupDim, withTabDim } from '../../ui/lib/roster/dims.mjs'
import { narrowRosterPlan } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { rosterShownGroups } from '../../ui/lib/chat/search.mjs'
import { injectPendingGroups } from '../../ui/lib/partner/partner.mjs'
import { catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const F = (node, device, nick, status = 'online', unread = 0) => ({ id: nick, node, device, nick, status, engine: 'claude', unread })
const FRIENDS = [F('H', '家用機', '甲'), F('H', '家用機', '乙', 'offline', 2), F('W', '工作機', '丙'), F('W', '工作機', '丁', 'online', 1)]
const pins = (...ids) => ids.map(id => ({ id, at: 1 }))
const shownFor = (saved, { narrow, skin = 'aero', tab = 'H', extra = {} }) => {
  const d = loadDims(saved)
  const plan = narrowRosterPlan({ narrow, skin, tabDim: d.tabDim, groupDim: d.groupDim, groupPicked: d.groupPicked, tab })
  return { plan, groups: rosterShownGroups(FRIENDS, { tabDim: d.tabDim, tabKey: plan.tabKey, groupDim: plan.groupDim, selfNode: 'H', selfName: '家用機', query: '', plainText: s => s, ...extra }) }
}
const nicks = groups => groups.flatMap(g => g.items.map(f => f.nick)).sort()

test('#3301 分頁依不分：存檔讀得回來，寬版走窄版同一條單欄路、列出全部設備', () => {
  assert.equal(loadDims({ tabDim: 'none', groupDim: 'status' }).tabDim, 'none')
  const { plan, groups } = shownFor({ tabDim: 'none', groupDim: 'status' }, { narrow: false })
  assert.equal(plan.flat, true)
  assert.equal(plan.tabKey, null)
  assert.deepEqual(nicks(groups), ['丁', '丙', '乙', '甲'].sort())
  assert.equal(shownFor({ tabDim: 'device', groupDim: 'status' }, { narrow: false }).plan.flat, false)
})

test('#3301 分頁依不分：夥伴分頁只有一格，未讀合計，紅點照亮', () => {
  const tabs = pageTabs(FRIENDS, 'none', { selfNode: 'H' })
  assert.deepEqual(tabs.all.map(t => [t.key, t.unread, t.total, t.empty]), [['all', 3, 4, false]])
})

test('#3301 不分組：一組無標頭清單，釘選在最前，沒有人就不出組', () => {
  const { groups } = shownFor({ tabDim: 'none', groupDim: 'none', groupPicked: true }, { narrow: false, extra: { pins: pins('丁', '乙') } })
  assert.deepEqual(groups.map(g => [g.key, g.kind, g.label]), [['none', 'none', '']])
  assert.deepEqual(groups[0].items.slice(0, 2).map(f => f.nick).sort(), ['丁', '乙'].sort())
  assert.equal(groups[0].items.length, 4)
  assert.deepEqual(groupItems([], 'none'), [])
})

test('#3301 不分組時啟動中的列併進同一份清單，不另起一個待處理標頭', () => {
  const groups = groupItems(FRIENDS, 'none')
  const out = injectPendingGroups(groups, [{ id: 'p', node: 'H', pending: true }])
  assert.deepEqual(out.map(g => g.key), ['none'])
  assert.equal(out[0].items[0].id, 'p')
})

test('#3301 沒存過與舊存檔的窄版：分頁依不分、分組依設備，和原本一樣', () => {
  for (const saved of [{}, { tabDim: 'device', groupDim: 'status' }, { tabDim: 'engine', groupDim: 'device' }, { tabDim: 'status', groupDim: 'engine', skin: 'line' }, { groupMode: 'engine' }]) {
    const { plan, groups } = shownFor(saved, { narrow: true })
    assert.deepEqual(plan, { flat: true, tabKey: null, groupDim: 'device' }, JSON.stringify(saved))
    assert.deepEqual(groups.map(g => g.key), ['device:H', 'device:W'], JSON.stringify(saved))
    assert.deepEqual(nicks(groups), nicks([{ items: FRIENDS }]), JSON.stringify(saved))
  }
  assert.equal(shownFor({}, { narrow: false }).plan.groupDim, 'status', '寬版預設照舊')
})

test('#3301 選過的分組依：窄版讀同一份設定，存檔重讀不掉', () => {
  for (const value of ['status', 'engine', 'device', 'none']) {
    const cur = { ...loadDims({}), ...withGroupDim(loadDims({}), value) }
    const back = loadDims(dimsToSave(cur))
    assert.equal(shownGroupDim({ ...back, narrow: true }), value, value)
  }
})

test('#3301 窄版選了設備而分頁依也是設備：存檔保留，寬版改用不撞的那個', () => {
  const back = loadDims(dimsToSave({ tabDim: 'device', groupDim: 'device', groupPicked: true }))
  assert.equal(back.groupDim, 'device')
  assert.equal(shownGroupDim({ ...back, narrow: true }), 'device')
  assert.equal(shownGroupDim({ ...back, narrow: false }), 'status')
})

test('#3301 寬版改分頁依保留「選過」，撞到同一維度才換分組依', () => {
  const picked = { tabDim: 'device', groupDim: 'engine', groupPicked: true }
  assert.deepEqual(withTabDim(picked, 'status'), { tabDim: 'status', groupDim: 'engine', groupPicked: true })
  assert.deepEqual(withTabDim(picked, 'engine'), { tabDim: 'engine', groupDim: 'status', groupPicked: true })
  assert.deepEqual(withTabDim(picked, 'none'), { tabDim: 'none', groupDim: 'engine', groupPicked: true })
})

test('#3301 還原預設等於沒選過：窄版回到設備、寬版回到預設', () => {
  const cur = { tabDim: 'device', groupDim: 'none', groupPicked: true }
  const next = { ...cur, ...withGroupDim(cur, '') }
  assert.equal(next.groupPicked, false)
  assert.equal(shownGroupDim({ ...next, narrow: true }), 'device')
  assert.equal(shownGroupDim({ ...next, narrow: false }), 'status')
})

const VALUES = { skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'device', groupDim: 'status', groupOrder: [] }
const panel = (values, layout) => mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', values: { ...VALUES, ...values }, layout })
const checked = m => m.find('.asn-segmented[aria-label="分組依"] .asn-seg[aria-checked="true"]').getAttribute('data-value')

test('#3301 窄版外觀頁亮著實際在用的分組依，點任何一個（含狀態）都送出，沒有一顆反灰', async () => {
  const m = panel({}, 'stack')
  try {
    assert.equal(checked(m), 'device')
    assert.equal(m.findAll('.asn-segmented[aria-label="分組依"] .asn-seg[disabled]').length, 0)
    await m.trigger(m.find('.asn-segmented[aria-label="分組依"] .asn-seg[data-value="status"]'), 'click')
    assert.deepEqual(m.emitted('pick'), [[{ key: 'groupDim', value: 'status' }]])
  } finally { m.unmount() }
  const wide = panel({}, 'split')
  try { assert.equal(checked(wide), 'status') } finally { wide.unmount() }
})

test('#3301 不分組時組的先後排未讀、全部夥伴、已封存，不另加說明', () => {
  const m = panel({ groupDim: 'none', groupPicked: true }, 'split')
  try {
    assert.deepEqual(m.findAll('.asn-look-order-row').map(r => r.querySelector('span').textContent), ['未讀', '全部夥伴', '已封存'])
    assert.equal(m.findAll('.asn-look-order .asn-note').length, 0)
  } finally { m.unmount() }
})

test('#3301 設定摘要寫得出不分與不分組', () => {
  assert.match(catSummary('look', { ...VALUES, tabDim: 'none', groupDim: 'none', groupPicked: true }), /分頁依不分、分組依不分組/)
  assert.match(catSummary('look', { ...VALUES, groupDim: 'engine', groupPicked: true }, { narrow: true }), /分組依廠商/)
})

test('#3301 畫面接線：不分時沒有左欄、不分組時沒有標頭、選過的值寫回存檔與快照', () => {
  const html = read('pages/list/list.html')
  assert.match(html, /<nav class="rail"[^>]*v-if="[^"]*dimTab !== 'none'">/)
  assert.match(html, /<button class="g-head" type="button" v-if="g\.kind !== 'none'"/)
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /case 'groupDim': case 'groupOrder': case 'sortBy': Object\.assign\(dims, rosterPick\(dims, op, value, \{ skin: skin\.value \}\)\); break/)
  assert.match(list, /groupPicked: dims\.groupPicked === true/)
  assert.match(read('pages/list/use-devices-voice.mjs'), /groupPicked: dims\.groupPicked === true/)
  assert.match(read('pages/list/use-devices-voice.mjs'), /visible: dims\.tabDim === 'device' \? dev\.value\.all\.map\(d => d\.key\) : null/)
})

test('#3301 窄欄的四顆單選鈕均分一列，不把第四顆擠到下一行', () => {
  const css = read('parts/style-settings.css')
  const box = css.slice(css.indexOf('@container (max-width:399px)'), css.indexOf('.asn-look-shot{'))
  assert.match(box, /\.asn-look-opt \.asn-segmented:has\(>:nth-child\(4\)\) \.asn-seg\{flex:1;min-width:0\}/)
})

test('#3301 無標頭清單接在別組後面時有分隔線，不會看起來屬於上一組', () => {
  assert.match(read('pages/list/list.html'), /<div v-for="g in partnerGroups" :key="g\.key" :class="\{ 'g-plain': g\.kind === 'none' \}">/)
  assert.match(read('parts/style-shell.css'), /\.list > div \+ \.g-plain\{[^}]*border-top-width:1px;border-top-style:solid\}/)
  assert.match(read('themes/base/style.css'), /\.list > div \+ \.g-plain\{border-top-color:var\(--line\)\}/)
})
