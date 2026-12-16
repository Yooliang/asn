import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { panelCarryOver } from '../../ui/lib/roster/narrow-shell.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { GUIDES } from '../../ui/lib/settings/guides.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4545 寬變窄時停在「設定：<分類>」：每個設定分類都改開窄版的同一個分類', () => {
  for (const { key } of SETTING_CATS) {
    const to = panelCarryOver({ before: '', now: 'chat', active: '@setting', panel: { setting: key } })
    assert.equal(to?.kind, 'setting', key)
    assert.ok(to.cat, key)
  }
  assert.deepEqual(panelCarryOver({ before: '', now: 'chat', active: '@setting', panel: { setting: 'voice' } }), { kind: 'setting', cat: 'voice' })
  assert.deepEqual(panelCarryOver({ before: '', now: 'list', active: '@setting', panel: { setting: 'look' } }), { kind: 'setting', cat: 'look' })
})

test('#4545 寬變窄時停在「指引」也改開窄版指引頁；沒選分類就只回名單', () => {
  assert.ok(GUIDES.length > 0)
  assert.deepEqual(panelCarryOver({ before: '', now: 'chat', active: '@guide', panel: { guide: GUIDES[0].key } }), { kind: 'guide' })
  assert.deepEqual(panelCarryOver({ before: '', now: 'chat', active: '@setting', panel: { setting: '' } }), { kind: 'none' })
})

test('#4545 不是寬變窄、或選中的不是面板分頁，就不動', () => {
  assert.equal(panelCarryOver({ before: 'chat', now: 'list', active: '@setting', panel: { setting: 'voice' } }), null)
  assert.equal(panelCarryOver({ before: 'list', now: '', active: '@setting', panel: { setting: 'voice' } }), null)
  assert.equal(panelCarryOver({ before: '', now: '', active: '@setting', panel: { setting: 'voice' } }), null)
  assert.equal(panelCarryOver({ before: '', now: 'chat', active: 'node1/視窗A', panel: { setting: 'voice' } }), null)
  assert.equal(panelCarryOver({ before: '', now: 'chat', active: '', panel: {} }), null)
})

test('#4545 接線：電腦名單頁在單欄欄位變化時回到名單並開窄版的頁', () => {
  const js = read('pages/list/list.js')
  assert.match(js, /watch\(paneOnly, \(now, before\) => \{[^}]*panelCarryOver\(\{ before, now, active: ui\.active, panel: ui\.panel \}\)[\s\S]*?pane\.showList = true[\s\S]*?narrowSet\.openCat\(to\.cat\)[\s\S]*?narrowSet\.openGuides\(\)/)
})
