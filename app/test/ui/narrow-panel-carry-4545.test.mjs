import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { panelCarryOver } from '../../ui/lib/roster/narrow-shell.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { GUIDES } from '../../ui/lib/settings/guides.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4545 單欄而選中「設定：<分類>」：每個設定分類都改開窄版的同一個分類', () => {
  for (const { key } of SETTING_CATS) {
    const to = panelCarryOver({ narrow: true, active: '@setting', panel: { setting: key } })
    assert.equal(to?.kind, 'setting', key)
    assert.ok(to.cat, key)
  }
  assert.deepEqual(panelCarryOver({ narrow: true, active: '@setting', panel: { setting: 'voice' } }), { kind: 'setting', cat: 'voice' })
})

test('#4545 單欄而選中「指引」也改開窄版指引頁；沒選分類就只回名單', () => {
  assert.ok(GUIDES.length > 0)
  assert.deepEqual(panelCarryOver({ narrow: true, active: '@guide', panel: { guide: GUIDES[0].key } }), { kind: 'guide' })
  assert.deepEqual(panelCarryOver({ narrow: true, active: '@setting', panel: { setting: '' } }), { kind: 'none' })
})

test('#4545 並排、或選中的不是面板分頁，就不動', () => {
  assert.equal(panelCarryOver({ narrow: false, active: '@setting', panel: { setting: 'voice' } }), null)
  assert.equal(panelCarryOver({ narrow: true, active: 'node1/視窗A', panel: { setting: 'voice' } }), null)
  assert.equal(panelCarryOver({ narrow: true, active: '', panel: {} }), null)
})

test('#4545 接線：單欄與否、選中分頁任一個變了都重看，啟動時也看一次', () => {
  const js = read('pages/list/list.js')
  assert.match(js, /watch\(\[\(\) => paneOnly\.value !== '', \(\) => ui\.active\], \(\[narrow, active\]\) => \{[^}]*panelCarryOver\(\{ narrow, active, panel: ui\.panel \}\)[\s\S]*?pane\.showList = true[\s\S]*?narrowSet\.openCat\(to\.cat\)[\s\S]*?narrowSet\.openGuides\(\)\n    \}, \{ immediate: true \}\)/)
})

test('#4545 窄版不畫寬版的指引清單：停在指引清單縮窄，落在窄版設定首頁', () => {
  const html = read('pages/list/list.html')
  assert.match(html, /class="list guide-list" v-if="paneOnly === '' && tab === 'guide'"/)
  assert.match(html, /class="list m-meview nf-home" v-if="paneOnly !== ''"/)
  assert.match(html, /<asn-phone-head v-if="paneOnly !== ''" :avatar="meAv"[^>]*title="設定"/)
})
