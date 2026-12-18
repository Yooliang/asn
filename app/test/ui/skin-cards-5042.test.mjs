import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnLookPanel } from '../../ui/parts/look-panel.mjs'
import { SKINS } from '../../ui/lib/settings/skin.mjs'
import { mountComponent } from '../helpers/render.mjs'

const css = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const SHEETS = ['parts/style-settings.css', 'themes/base/mobile.css', 'themes/base/style.css', 'themes/base/shared-look.css']

const theme = (layout, skin) => {
  const m = mountComponent(AsnLookPanel, { items: [{ key: 'skin' }], skin, layout })
  try { return m.find('.asn-look-sec.is-theme')?.outerHTML.replace(/<!--.*?-->/g, '') ?? '' } finally { m.unmount() }
}

for (const skin of SKINS) {
  test(`#5042 手機的外觀三選一和電腦是同一款圖卡（選 ${skin}）`, () => {
    const phone = theme('stack', skin)
    assert.ok(phone, '手機也有「主題」那一段圖卡')
    assert.equal(phone, theme('split', skin))
  })
}

test('#5042 手機樣式不藏縮圖、不把圖卡排回清單列，選中只用右上角的勾表示', () => {
  assert.doesNotMatch(css('themes/base/mobile.css'), /skin-(mini|opt|pick)|asn-look-(skin|check)/)
  for (const sheet of SHEETS) assert.doesNotMatch(css(sheet), /\.is-stack[^{]*\.(skin-|asn-look-check)/, sheet)
  assert.match(css('parts/style-settings.css'), /\.asn-look-skin\.is-split input\{position:absolute;opacity:0/)
})
