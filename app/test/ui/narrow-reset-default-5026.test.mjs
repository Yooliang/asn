import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rosterAtDefault } from '../../ui/lib/roster/dims.mjs'
import { AsnLookPanel, LOOK_RESET, LOOK_RESET_DONE, lookItems } from '../../ui/parts/look-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { mountComponent } from '../helpers/render.mjs'

const LOOK = { frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color' }
const SAVED = { tabDim: 'status', groupDim: 'engine', groupPicked: false, groupOrder: [], sortBy: 'recent' }
const mount = (values, { skin = 'aero', layout = 'stack', phone = false } = {}) => mountComponent(AsnLookPanel, {
  items: phone ? lookItems(capsAndroid, LOOK_CUSTOM.mobile) : lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin, values: { ...LOOK, ...values }, layout,
})
const resetBtn = m => [...m.findAll('.asn-look-reset button')].find(b => b.textContent.trim() === LOOK_RESET)

test('#5026 窄版沒選過分組依時「還原預設」照畫面顯示的分組依比：按了不會變就反灰', () => {
  for (const phone of [false, true]) {
    const m = mount(SAVED, { skin: 'line', phone })
    try {
      assert.equal(resetBtn(m).disabled, true, phone ? '手機' : '電腦窄版')
      assert.equal(m.find('.asn-look-reset .asn-note')?.textContent.trim(), LOOK_RESET_DONE)
    } finally { m.unmount() }
  }
  assert.equal(rosterAtDefault(SAVED, ['groupDim', 'sortBy'], { skin: 'line', narrow: true }), true)
  assert.equal(rosterAtDefault(SAVED, ['groupDim', 'sortBy'], { skin: 'line' }), false, '寬版畫面上是廠商，還原會變，不能反灰')
})

test('#5026 窄版按了真的會變時「還原預設」照樣能按', () => {
  const cases = [
    ['分頁依有顯示且不是預設', SAVED, { skin: 'aero' }],
    ['分組依是自己選的廠商', { ...SAVED, tabDim: 'device', groupPicked: true }, { skin: 'aero' }],
    ['排序依不是預設', { ...SAVED, sortBy: 'name' }, { skin: 'line' }],
    ['組的先後改過', { ...SAVED, groupOrder: ['archived'] }, { skin: 'line' }],
  ]
  for (const [name, values, opts] of cases) {
    const m = mount(values, opts)
    try { assert.equal(resetBtn(m).disabled, false, name) } finally { m.unmount() }
  }
})
