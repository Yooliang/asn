import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { styleCss } from '../helpers/ui-css.mjs'
import { SCENARIOS } from '../smoke/smoke-scenarios.mjs'
import { GROUP_OFFLINE_MANY_ROOM } from '../smoke/smoke-fixtures.mjs'

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const css = () => styleCss() + [
  '../../ui/themes/base/kit.css',
  '../../ui/themes/base/mobile.css',
  '../../ui/themes/shared/skin-common.css',
  '../../ui/themes/modern/modern.css',
  '../../ui/themes/line/line.css',
].map(read).join('\n')

const menuStyle = skin => {
  const win = new Window({ url: 'http://localhost/' })
  const doc = win.document
  doc.documentElement.dataset.skin = skin
  const style = doc.createElement('style')
  style.textContent = css()
  doc.head.appendChild(style)
  doc.body.innerHTML = '<div class="m-chat is-room"><header class="m-plate-head"><div class="m-head-offline"><ul class="m-plus-menu m-offline-menu"><li>成員</li></ul></div></header></div>'
  const cs = win.getComputedStyle(doc.querySelector('.m-offline-menu'))
  return { overflowY: cs.overflowY, maxHeight: cs.maxHeight }
}

test('#5478 手機群組的離線名單：有最大高度、超過就在名單裡捲動（現代、LINE 外觀）', () => {
  for (const skin of ['modern', 'line']) {
    const s = menuStyle(skin)
    assert.equal(s.overflowY, 'auto', skin)
    assert.match(s.maxHeight, /dvh$/, `${skin}：最大高度要跟著螢幕高（${s.maxHeight}）`)
  }
})

test('#5478 名單的捲動不連帶捲動後面的頁面', () => {
  assert.match(read('../../ui/themes/shared/skin-common.css'), /\.m-offline-menu\{[^}]*max-height:60dvh;overflow-y:auto;overscroll-behavior:contain\}/)
})

test('#5478 冒煙情境：多位離線成員的群組，窄版（現代、LINE、矮螢幕）與電腦版都量名單高度與捲動', () => {
  const want = ['list-group-offline-many-narrow-modern', 'list-group-offline-many-narrow-line', 'list-group-offline-many-short-modern', 'list-group-offline-many-desktop-modern', 'list-group-offline-few-narrow-modern']
  const byKey = new Map(SCENARIOS.map(s => [s.name, s]))
  for (const key of want) {
    const sc = byKey.get(key)
    assert.ok(sc, key)
    assert.equal(sc.probe.goffline.scroll === 'many' || sc.probe.goffline.scroll === 'few', true, key)
  }
  assert.ok(GROUP_OFFLINE_MANY_ROOM.members.filter(m => m.online === false).length >= 20)
})
