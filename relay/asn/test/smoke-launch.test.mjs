// scripts/smoke-launch.mjs、scripts/smoke-skins.mjs：開新夥伴／新電腦引導幾支探測共用的假資料、情境外形與外觀清單（#2479 清債，原本各抄一份）。
// 期待值是改前各探測檔裡那幾行舊程式的原樣，逐字寫死，免得跟著程式一起錯。
import test from 'node:test'
import assert from 'node:assert/strict'
import { CLAUDE, TOOL, detectTools, listScene } from '../scripts/smoke-launch.mjs'
import { SKIN_NAMES, SKIN_PAIRS } from '../scripts/smoke-skins.mjs'
import { GUIDE_TOOLS } from '../scripts/smoke-probes/newComputerGuide.mjs'

test('TOOL：偵測到的工具；有裝才能登入，其他欄位固定', () => {
  assert.deepEqual(TOOL('claude', true), { id: 'claude', label: 'claude', binary_found: true, install_available: false, login_available: true, install_blurb: '', login_blurb: '', version: '' })
  assert.deepEqual(TOOL('grok', false), { id: 'grok', label: 'grok', binary_found: false, install_available: false, login_available: false, install_blurb: '', login_blurb: '', version: '' })
})

test('detectTools：五個工具照 claude、codex、agy、grok、pi 的順序，只有名單裡的算有裝', () => {
  const d = detectTools(['claude', 'agy'])
  assert.equal(d.checked_at, '0')
  assert.deepEqual(d.tools.map(t => t.id), ['claude', 'codex', 'agy', 'grok', 'pi'])
  assert.deepEqual(d.tools.map(t => t.binary_found), [true, false, true, false, false])
  assert.deepEqual(d.tools.map(t => t.login_available), [true, false, true, false, false])
  assert.deepEqual(detectTools([]).tools.map(t => t.binary_found), [false, false, false, false, false])
  assert.deepEqual(GUIDE_TOOLS.partial.tools.map(t => t.binary_found), [true, true, true, false, false])
})

test('CLAUDE：只有一個、使用中的帳號', () => {
  assert.deepEqual(CLAUDE, [{ email: 'me@example.com', plan: 'pro', current: true }])
})

test('listScene：桌面版情境外形（預設 900x760、ready 是 #app.win、照名稱存截圖）', () => {
  assert.deepEqual(listScene({ name: 'x', state: { signedIn: true }, probe: { k: 1 } }), {
    name: 'x', page: 'list.html', width: 900, height: 760, state: { signedIn: true }, ready: '#app.win', probe: { k: 1 }, shot: 'x.png',
  })
  const noShot = listScene({ name: 'y', width: 1100, height: 700, state: {}, probe: {}, shot: false })
  assert.equal('shot' in noShot, false, 'shot 給 false 就不存截圖')
  assert.equal(noShot.width, 1100)
  assert.equal(noShot.height, 700)
})

test('外觀清單：三套外觀，aero 不帶 skin、其餘帶自己的名字', () => {
  assert.deepEqual(SKIN_NAMES, ['aero', 'modern', 'line'])
  assert.deepEqual(SKIN_PAIRS, [['', 'aero'], ['modern', 'modern'], ['line', 'line']])
  assert.deepEqual(SKIN_PAIRS.map(([, label]) => label), SKIN_NAMES)
})
