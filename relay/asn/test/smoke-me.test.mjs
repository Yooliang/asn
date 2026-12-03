// scripts/smoke-me.mjs：電腦版「me」存檔樣板（#2479 清債）。
// 這裡鎖兩件事：①樣板算出來的形狀（含鍵的順序，因為它會被 JSON.stringify 放進假後台）；②各支冒煙檔不再自己抄一份 session 物件。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deskMe, settingMe, storeWithMe } from '../scripts/smoke-me.mjs'

const scriptsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts')

test('deskMe：預設第一個分頁是目前分頁、設定面板沒開', () => {
  assert.equal(
    JSON.stringify(deskMe({ tabs: ['P/demo', 'P/demo2'] })),
    '{"winMode":"merged","session":{"v":1,"tabs":[{"id":"P/demo"},{"id":"P/demo2"}],"active":{"id":"P/demo"},"panel":{"guide":"","setting":""},"windows":[],"panelWindows":[]}}',
  )
})

test('deskMe：active 可以指定、extra 放在 winMode 後面（鍵的順序不變）', () => {
  const me = deskMe({ tabs: ['a', 'b'], active: 'b', extra: { dpMode: 'left' } })
  assert.deepEqual(Object.keys(me), ['winMode', 'dpMode', 'session'])
  assert.equal(me.session.active.id, 'b')
})

test('settingMe：只開設定分頁、停在指定的類別', () => {
  const me = settingMe('devices')
  assert.deepEqual(me.session.tabs, [{ id: '@setting' }])
  assert.deepEqual(me.session.active, { id: '@setting' })
  assert.equal(me.session.panel.setting, 'devices')
  assert.deepEqual(Object.keys(settingMe('look', { dpMode: 'left', bubble: 'none' })), ['winMode', 'dpMode', 'bubble', 'session'])
})

test('storeWithMe：只換 me（JSON 字串）、其他鍵原樣保留，extra 的鍵放在 me 前面', () => {
  const t = { store_load: { by: 'key', values: { chats: 'C', me: 'old' }, fallback: null } }
  const r = storeWithMe(t, { navTab: 'me' }, { chats: 'NEW' })
  assert.deepEqual(Object.keys(r), ['by', 'values', 'fallback'])
  assert.deepEqual(Object.keys(r.values), ['chats', 'me'])
  assert.equal(r.values.chats, 'NEW')
  assert.equal(r.values.me, '{"navTab":"me"}')
  assert.equal(t.store_load.values.me, 'old', '原本的表不能被改到')
})

test('冒煙檔不再自己抄一份 session 物件或 store_load 展開（要用就 import smoke-me.mjs）', () => {
  const files = [
    ...fs.readdirSync(scriptsDir).filter(f => /^smoke.*\.mjs$/.test(f)).map(f => path.join(scriptsDir, f)),
    ...fs.readdirSync(path.join(scriptsDir, 'smoke-probes')).filter(f => f.endsWith('.mjs')).map(f => path.join(scriptsDir, 'smoke-probes', f)),
  ].filter(f => path.basename(f) !== 'smoke-me.mjs')
  for (const [needle, use] of [['panelWindows: []', 'deskMe／settingMe'], ['...t.store_load.values', 'storeWithMe']]) {
    const copies = files.filter(f => fs.readFileSync(f, 'utf8').includes(needle)).map(f => path.relative(scriptsDir, f))
    assert.deepEqual(copies, [], `這幾支又自己寫了一份，請改用 smoke-me.mjs 的 ${use}：${copies.join('、')}`)
  }
})
