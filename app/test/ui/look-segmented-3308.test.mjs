import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { segView } from '../../ui/lib/core/ui-kit.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { SKINS } from '../../ui/lib/settings/skin.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { mountComponent } from '../helpers/render.mjs'

const ST = { frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'engine', groupDim: 'device' }

test('分段鈕：只有現值那段勾著，壞選項濾掉（#3308）', () => {
  assert.deepEqual(segView([{ value: 'custom', label: '自訂' }, { value: 'native', label: '原生' }], 'native'),
    [{ value: 'custom', label: '自訂', checked: false }, { value: 'native', label: '原生', checked: true }])
  assert.deepEqual(segView(null, 'x'), [])
  assert.deepEqual(segView([{ value: 1 }, null, { value: 'a' }], 'a'), [{ value: 'a', label: 'a', checked: true }])
})

test('外觀頁不再有整頁寬下拉，分區與主題打勾在（#3308）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /<select/)
  assert.match(src, /asn-segmented/)
  for (const t of ['視窗', '頭像、工具列與文字', '名單']) assert.ok(src.includes(t), t)
  assert.match(src, /asn-look-check/)
})

test('分區順序照 #1547 定案：視窗外框、視窗模式、頭像模式、工具列位置、文字底色、分頁依、分組依（#3308）', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/look-panel.mjs', import.meta.url), 'utf8')
  const sec = src.match(/const SECTIONS = \[(.*)\]/)[1]
  assert.deepEqual([...sec.matchAll(/'(frame|mode|dpMode|toolbar|bubble|tabDim|groupDim)'/g)].map(m => m[1]), ['frame', 'mode', 'dpMode', 'toolbar', 'bubble', 'tabDim', 'groupDim'])
})

test('掛載外觀頁：畫面上有三個區標題，文字與順序照定案（#3308）', () => {
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin: 'aero', values: { ...ST }, layout: 'split' })
  try {
    assert.deepEqual(m.findAll('.asn-look-sec-h').map(h => h.textContent.trim()), ['視窗', '頭像、工具列與文字', '名單'])
    const inSec = m.findAll('.asn-look-sec').map(sec => [...sec.querySelectorAll('.asn-segmented')].map(x => x.getAttribute('aria-label')))
    assert.deepEqual(inSec, [['視窗外框', '視窗模式'], ['頭像模式', '工具列位置', '文字底色'], ['分頁依', '分組依']])
  } finally { m.unmount() }
})

test('掛載外觀頁：電腦與手機都只有選中的主題卡有勾（#3308）', () => {
  for (const [caps, custom, layout, skin] of [[capsDesktop, LOOK_CUSTOM.desktop, 'split', 'modern'], [capsAndroid, LOOK_CUSTOM.mobile, 'stack', 'line']]) {
    const m = mountComponent(AsnLookPanel, { items: lookItems(caps, custom), skin, values: { ...ST }, layout })
    try {
      const cards = m.findAll('label.skin-opt')
      assert.deepEqual(cards.map(c => c.querySelector('input[type="radio"]').value), SKINS)
      assert.deepEqual(cards.map(c => c.querySelector('.asn-look-check')?.textContent ?? null), SKINS.map(k => k === skin ? '✓' : null), `${layout} 只有 ${skin} 那張卡有勾`)
    } finally { m.unmount() }
  }
})

test('分段鈕與分區、打勾的新樣式選擇器都在（#3308）', () => {
  const kit = fs.readFileSync(new URL('../../ui/themes/base/kit.css', import.meta.url), 'utf8')
  const set = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  for (const sel of ['.asn-segmented{', '.asn-segmented .asn-seg{', '.asn-segmented .asn-seg.is-on{']) assert.ok(kit.includes(sel), sel)
  for (const sel of ['.asn-look-check{', '.asn-look-sec{', '.asn-look-sec-h{']) assert.ok(set.includes(sel), sel)
})
