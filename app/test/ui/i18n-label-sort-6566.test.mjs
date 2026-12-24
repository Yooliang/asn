import test from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { deviceItems, deviceTabs, groupInDevice } from '../../ui/lib/roster/tabs.mjs'

const goneTabs = () => deviceTabs([
  { node: 'H', device: '家用機', nick: 'h', status: 'online', unread: 0 },
  { node: 'X', device: '貓', nick: 'x', status: 'offline', unread: 0 },
  { node: 'Y', device: '馬', nick: 'y', status: 'offline', unread: 0 },
], { selfNode: 'H', nodeOrder: ['H'] }).all.map(t => t.label)

test('#6566 介面標籤照目前語言排序：繁中馬在貓前，英文貓在馬前', () => {
  try {
    setLang('zh-Hant')
    assert.deepEqual(goneTabs(), ['家用機', '馬', '貓'])
    setLang('en')
    assert.deepEqual(goneTabs(), ['家用機', '貓', '馬'])
  } finally { setLang('zh-Hant') }
})

test('#6566 引擎分組鍵照目前語言排序', () => {
  const items = [{ engine: '貓', nick: 'x', status: 'online' }, { engine: '馬', nick: 'y', status: 'online' }]
  try {
    setLang('zh-Hant')
    assert.deepEqual(groupInDevice(items, 'engine').map(g => g.key), ['engine:馬', 'engine:貓'])
    setLang('en')
    assert.deepEqual(groupInDevice(items, 'engine').map(g => g.key), ['engine:貓', 'engine:馬'])
  } finally { setLang('zh-Hant') }
})

test('#6566 夥伴名字排序不跟介面語言走，兩種語言順序相同', () => {
  const friends = [
    { node: 'H', nick: '貓', status: 'online' },
    { node: 'H', nick: '馬', status: 'online' },
  ]
  try {
    for (const lang of ['zh-Hant', 'en']) {
      setLang(lang)
      assert.deepEqual(deviceItems(friends, 'H').map(f => f.nick), ['馬', '貓'])
      assert.deepEqual(groupInDevice(friends, 'status').flatMap(g => g.items.map(f => f.nick)), ['馬', '貓'])
    }
  } finally { setLang('zh-Hant') }
})
