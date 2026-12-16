import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { carryPanelToFourth, panelCarryOver } from '../../ui/lib/roster/narrow-shell.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { GUIDES } from '../../ui/lib/settings/guides.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4545 單欄而選中「設定：<分類>」：每個設定分類都改開窄版的同一個分類', () => {
  for (const { key } of SETTING_CATS) {
    const to = panelCarryOver({ narrow: true, active: '@setting', panel: { setting: key } })
    assert.equal(to?.kind, 'setting', key)
    assert.ok(to.cat, key)
  }
  assert.deepEqual(panelCarryOver({ narrow: true, active: '@setting', panel: { setting: 'voice' } }), { kind: 'setting', cat: 'notify' })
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

const wired = (column, active, setting = 'look') => {
  const state = { column, ui: { active, panel: { setting } } }, did = []
  let run, seen, opts
  carryPanelToFourth({
    watch: (sources, cb, o) => { run = () => { const now = sources.map(f => f()); if (!seen || now.some((v, i) => v !== seen[i])) cb(seen = now) }; opts = o; run() },
    column: () => state.column, ui: state.ui,
    toList: () => { did.push('list'); state.column = 'list' }, openCat: c => did.push(`cat:${c}`), openGuides: () => did.push('guides'),
  })
  return { state, did, run: () => run(), opts }
}

test('#4545 停在名單時選中分頁被換成設定分頁（終端結束自動關分頁）：不把人切走', () => {
  const w = wired('list', 'node1/term')
  w.state.ui.active = '@setting'
  w.run()
  assert.deepEqual(w.did, [])
})

test('#4545 右邊那欄顯示的是面板分頁才帶過去：啟動、寬變窄、停在對話時輪到面板分頁', () => {
  const started = wired('chat', '@setting')
  assert.deepEqual(started.did, ['list', 'cat:look'])
  assert.deepEqual(started.opts, { immediate: true })
  const resized = wired('', '@setting')
  assert.deepEqual(resized.did, [])
  resized.state.column = 'chat'
  resized.run()
  assert.deepEqual(resized.did, ['list', 'cat:look'])
  const closed = wired('chat', 'node1/term')
  closed.state.ui.active = '@guide'
  closed.run()
  assert.deepEqual(closed.did, ['list', 'guides'])
})

test('#4545 接線：電腦名單頁把單欄欄位、返回名單與窄版頁接上', () => {
  const js = read('pages/list/list.js')
  assert.match(js, /carryPanelToFourth\(\{ watch, column: \(\) => paneOnly\.value, ui, toList: narrowBack\.back, openCat: narrowSet\.openCat, openGuides: narrowSet\.openGuides \}\)/)
})

test('#4545 窄版不畫寬版的指引清單：停在指引清單縮窄，落在窄版設定首頁', () => {
  const html = read('pages/list/list.html')
  assert.match(html, /class="list guide-list" v-if="paneOnly === '' && tab === 'guide'"/)
  assert.match(html, /class="list m-meview nf-home" v-if="paneOnly !== ''"/)
  assert.match(html, /<asn-phone-head v-if="paneOnly !== ''" :avatar="meAv"[^>]*title="設定"/)
})
