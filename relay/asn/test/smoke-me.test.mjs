// scripts/smoke-me.mjs：電腦版「me」存檔樣板（#2479 清債）。
// 這裡鎖兩件事：①樣板算出來的形狀（含鍵的順序，因為它會被 JSON.stringify 放進假後台）；②各支冒煙檔不再自己抄一份 session 物件。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deskMe, settingMe } from '../scripts/smoke-me.mjs'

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

test('冒煙檔不再自己抄一份 session 物件（要用就 import smoke-me.mjs）', () => {
  const files = [
    ...fs.readdirSync(scriptsDir).filter(f => /^smoke.*\.mjs$/.test(f)).map(f => path.join(scriptsDir, f)),
    ...fs.readdirSync(path.join(scriptsDir, 'smoke-probes')).filter(f => f.endsWith('.mjs')).map(f => path.join(scriptsDir, 'smoke-probes', f)),
  ].filter(f => path.basename(f) !== 'smoke-me.mjs')
  const copies = files.filter(f => fs.readFileSync(f, 'utf8').includes('panelWindows: []')).map(f => path.relative(scriptsDir, f))
  assert.deepEqual(copies, [], `這幾支又自己寫了 session 物件，請改用 smoke-me.mjs 的 deskMe／settingMe：${copies.join('、')}`)
})
