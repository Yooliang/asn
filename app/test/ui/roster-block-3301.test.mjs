import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DEFAULT_DIMS, DEFAULT_SORT_BY, loadDims, normalizeSortBy, rosterAtDefault, rosterPick, rosterResetPicks, shownGroupDim, withGroupDim, withTabDim } from '../../ui/lib/roster/dims.mjs'
import { AsnLookPanel, LOOK_GROUP_NOT_TAB, LOOK_HELP, LOOK_RESET, LOOK_RESET_DONE, lookItems } from '../../ui/parts/look-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { mountComponent } from '../helpers/render.mjs'

const LOOK = { frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color' }
const FRESH = { tabDim: DEFAULT_DIMS.tabDim, groupDim: DEFAULT_DIMS.groupDim, groupPicked: false, groupOrder: [], sortBy: DEFAULT_SORT_BY }
const mount = (values, { skin = 'aero', layout = 'split', phone = false } = {}) => mountComponent(AsnLookPanel, {
  items: phone ? lookItems(capsAndroid, LOOK_CUSTOM.mobile) : lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin, values: { ...LOOK, ...values }, layout,
})
const resetBtn = m => [...m.findAll('.asn-look-reset button')].find(b => b.textContent.trim() === LOOK_RESET)
const src = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')

test('#3301 第四片：沒改過名單設定時「還原預設」反灰、旁邊直接寫出已經是預設（觸控也看得到），按了不送任何東西', async () => {
  for (const [layout, phone] of [['split', false], ['stack', false], ['stack', true]]) {
    const m = mount(FRESH, { layout, phone })
    try {
      const b = resetBtn(m)
      assert.equal(b.disabled, true, `${layout}${phone ? ' 手機' : ''}：已經是預設要反灰`)
      assert.equal(m.find('.asn-look-reset .asn-note')?.textContent.trim(), LOOK_RESET_DONE)
      b.click(); await m.nextTick()
      assert.deepEqual(m.emitted('pick') ?? [], [])
    } finally { m.unmount() }
  }
})

test('#3301 第四片：名單四項任何一項跟預設不同，「還原預設」就能按', () => {
  const changed = {
    分頁依: { tabDim: 'engine' },
    分組依選過: { groupDim: 'status', groupPicked: true },
    舊存檔的分組依: { groupDim: 'engine' },
    排序依: { sortBy: 'name' },
    組的先後: { groupOrder: ['archived'] },
  }
  for (const [name, diff] of Object.entries(changed)) {
    const m = mount({ ...FRESH, ...diff })
    try {
      const b = resetBtn(m)
      assert.equal(b.disabled, false, name)
      assert.equal(m.find('.asn-look-reset .asn-note'), null, name)
    } finally { m.unmount() }
  }
})

test('#3301 第四片：清新外觀藏了分頁依，只有分頁依不同時「還原預設」照樣反灰（按了也不會動它，#3308）', () => {
  const m = mount({ ...FRESH, tabDim: 'engine' }, { skin: 'line' })
  try { assert.equal(resetBtn(m).disabled, true) } finally { m.unmount() }
})

test('#3301 第四片：窄版跟手機的「還原預設」也把分頁依清回預設，順序跟寬版一樣', async () => {
  for (const phone of [false, true]) {
    const m = mount({ ...FRESH, tabDim: 'status', groupDim: 'none', groupPicked: true, sortBy: 'name', groupOrder: ['archived'] }, { layout: 'stack', phone })
    try {
      resetBtn(m).click(); await m.nextTick()
      assert.deepEqual(m.emitted('pick'), [[{ key: 'tabDim', value: DEFAULT_DIMS.tabDim }], [{ key: 'groupDim', value: '' }], [{ key: 'sortBy', value: DEFAULT_SORT_BY }], [{ key: 'groupOrder', value: [] }]], phone ? '手機' : '電腦窄版')
    } finally { m.unmount() }
  }
})

test('#3301 第四片：還原送出的每一項照名單真的套用的函式套上去，結果就是沒存過設定的樣子', () => {
  const dirty = { tabDim: 'status', groupDim: 'none', groupPicked: true, sortBy: 'name', groupOrder: ['archived', 'unread'] }
  const keys = ['tabDim', 'groupDim', 'sortBy']
  assert.equal(rosterAtDefault(dirty, keys), false)
  const after = rosterResetPicks(keys).reduce((d, p) => ({ ...d, ...rosterPick(d, p.key, p.value) }), dirty)
  assert.equal(rosterAtDefault(after, keys), true)
  const fresh = loadDims({})
  assert.deepEqual([after.tabDim, after.groupDim, after.groupPicked, after.sortBy, after.groupOrder], [fresh.tabDim, fresh.groupDim, false, DEFAULT_SORT_BY, []])
  assert.equal(shownGroupDim({ ...after, narrow: true }), 'device', '窄版回到沒選過的設備分組')
})

test('#3301 第四片：「還原預設」算的結果跟名單畫面套設定同一套：rosterPick 用的就是 list.js 套值用的那幾個函式', () => {
  const list = src('../../ui/pages/list/list.js'), ads = src('../../ui/pages/list/ads-terms.mjs')
  assert.match(ads, /export const setTabDim = v => Object\.assign\(dims, withTabDim\(dims, v\)\)/)
  assert.match(list, /case 'tabDim': setTabDim\(value\); break/)
  assert.match(list, /case 'groupDim': Object\.assign\(dims, withGroupDim\(dims, value\)\); break/)
  assert.match(list, /case 'groupOrder': dims\.groupOrder = Array\.isArray\(value\) \? value\.filter\(v => typeof v === 'string'\) : \[\]; break/)
  assert.match(list, /case 'sortBy': dims\.sortBy = normalizeSortBy\(value\); break/)
  const cur = { ...loadDims({ tabDim: 'engine', groupDim: 'status', groupPicked: true, sortBy: 'name', groupOrder: ['archived', 3] }) }
  assert.deepEqual(rosterPick(cur, 'tabDim', 'device'), withTabDim(cur, 'device'))
  assert.deepEqual(rosterPick(cur, 'groupDim', ''), withGroupDim(cur, ''))
  assert.deepEqual(rosterPick(cur, 'sortBy', 'bogus'), { sortBy: normalizeSortBy('bogus') })
  assert.deepEqual(rosterPick(cur, 'groupOrder', ['archived', 3]), { groupOrder: ['archived'] })
  assert.deepEqual(rosterPick(cur, 'skin', 'line'), {})
  assert.match(src('../../ui/parts/look-panel.mjs'), /rosterAtDefault\(props\.values, resetKeys\(items\)\)/)
})

test('#3301 第四片：窄版沒有左欄，分組依不受分頁依限制，說明也不說「不能與分頁依相同」；排序依的「狀態」不看分頁依反灰', () => {
  const values = { ...FRESH, tabDim: 'status', groupDim: 'engine', groupPicked: true }
  const narrow = mount(values, { layout: 'stack' })
  try {
    assert.equal(narrow.find('.asn-segmented[aria-label="分組依"] .asn-seg[data-value="status"]').disabled, false)
    assert.equal(narrow.find('.asn-segmented[aria-label="排序依"] .asn-seg[data-value="status"]').disabled, false)
    narrow.find('[aria-label="分組依說明"]').click()
    assert.ok(!narrow.container.textContent.includes(LOOK_GROUP_NOT_TAB))
  } finally { narrow.unmount() }
  const wide = mount(values)
  try {
    assert.equal(wide.find('.asn-segmented[aria-label="分組依"] .asn-seg[data-value="status"]').disabled, true)
    assert.equal(wide.find('.asn-segmented[aria-label="排序依"] .asn-seg[data-value="status"]').disabled, true)
  } finally { wide.unmount() }
  assert.match(LOOK_HELP.tabDim, /只看/)
})
