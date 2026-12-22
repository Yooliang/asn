import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { UI_SCALES, UI_SCALE_DEFAULT, normalizeUiScale } from '../../ui/lib/settings/ui-scale.mjs'
import { ME_FIELDS_DESKTOP } from '../../ui/lib/core/storage-keys.mjs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { initFrame, installScaleKeys, scaleKeyDelta } from '../../ui/lib/core/tauri.mjs'
import { windowPortsFor } from '../../ui/shells/window-ports.mjs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { mountComponent } from '../helpers/render.mjs'

const key = (k, extra = {}) => ({ key: k, code: '', ctrlKey: true, metaKey: false, altKey: false, ...extra })

test('#5943 檔位只有 100／110／125／150，其他值一律回 100', () => {
  assert.deepEqual([...UI_SCALES], [100, 110, 125, 150])
  assert.equal(UI_SCALE_DEFAULT, 100)
  for (const ok of UI_SCALES) assert.equal(normalizeUiScale(ok), ok)
  for (const bad of [0, 99, 130, 175, 200, '125', null, undefined, NaN]) assert.equal(normalizeUiScale(bad), 100, String(bad))
})

test('#5943 Ctrl＋加號／減號／0：加號與等號、數字鍵盤都算；沒按 Ctrl 或同時按 Alt 不算', () => {
  assert.equal(scaleKeyDelta(key('+')), 1)
  assert.equal(scaleKeyDelta(key('=')), 1)
  assert.equal(scaleKeyDelta(key('', { code: 'NumpadAdd' })), 1)
  assert.equal(scaleKeyDelta(key('-')), -1)
  assert.equal(scaleKeyDelta(key('_')), null, 'Ctrl＋Shift＋減號（_）是終端的復原，不攔')
  assert.equal(scaleKeyDelta(key('', { code: 'NumpadSubtract' })), -1)
  assert.equal(scaleKeyDelta(key('0')), 0)
  assert.equal(scaleKeyDelta(key('', { code: 'Numpad0' })), 0)
  assert.equal(scaleKeyDelta(key('+', { ctrlKey: false })), null)
  assert.equal(scaleKeyDelta(key('+', { altKey: true })), null)
  assert.equal(scaleKeyDelta(key('a')), null)
  assert.equal(scaleKeyDelta(null), null)
})

test('#5943 按鍵進後台的「步進」指令：一次一格、擋掉瀏覽器自己的縮放、後台失敗只寫記錄', async () => {
  const handlers = []
  const target = { addEventListener: (type, fn, capture) => handlers.push([type, fn, capture]) }
  const steps = []
  installScaleKeys(target, async d => { steps.push(d) })
  assert.equal(handlers.length, 1)
  const [type, fn, capture] = handlers[0]
  assert.equal(type, 'keydown')
  assert.equal(capture, true, '要在最前面接，終端與輸入框才不會先吃掉')
  const evt = k => ({ ...key(k), prevented: false, preventDefault() { this.prevented = true } })
  const [a, b, c, d] = [evt('+'), evt('-'), evt('0'), evt('x')]
  for (const e of [a, b, c, d]) fn(e)
  assert.deepEqual(steps, [1, -1, 0])
  assert.deepEqual([a.prevented, b.prevented, c.prevented, d.prevented], [true, true, true, false])
  const logs = []
  const info = console.info
  console.info = (...x) => logs.push(x.join(' '))
  try {
    const failing = []
    installScaleKeys({ addEventListener: (_t, f) => failing.push(f) }, async () => { throw new Error('壞了') })
    failing[0](evt('+'))
    await new Promise(r => setTimeout(r, 5))
  } finally { console.info = info }
  assert.ok(logs.some(l => l.includes('介面大小改不了') && l.includes('壞了')), logs.join('|'))
})

test('#5943 每扇視窗載入都向後台套一次介面大小，後台推 asn:ui-scale 時通知頁面', async () => {
  const calls = []
  const orig = host
  setHost({ available: true, hasEvent: false, window: null, invoke: async cmd => { calls.push(cmd); return cmd === 'frame_native' ? false : 125 } })
  const doc = globalThis.document
  globalThis.document = { documentElement: { classList: { toggle: () => {} } } }
  const on = {}
  try {
    await initFrame({ on: (name, fn) => { on[name] = fn }, ready: async () => {} })
  } finally { setHost(orig); globalThis.document = doc }
  assert.deepEqual(calls, ['frame_native', 'ui_scale_apply'])
  assert.equal(typeof on['asn:ui-scale'], 'function')
})

test('#5943 外觀頁：電腦有「介面大小」四檔，手機與網頁沒有；選了就送出同一個設定鍵', () => {
  const keys = caps => lookItems(caps, true).map(i => i.key)
  assert.ok(keys(capsDesktop).includes('uiScale'))
  assert.ok(!keys(capsAndroid).includes('uiScale'))
  assert.ok(!keys(capsWeb).includes('uiScale'))
  const values = { skin: 'aero', frame: 'custom', mode: 'split', dpMode: 'left', toolbar: 'top', bubble: 'none', tabDim: 'status', groupDim: 'device', groupOrder: [], uiScale: 125 }
  const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, true), skin: 'aero', layout: 'split', values })
  try {
    const row = [...m.findAll('.asn-look-opt')].find(r => r.querySelector('.asn-look-opt-lab').textContent === '介面大小')
    assert.ok(row, '外觀頁要有「介面大小」這一列')
    const radios = [...row.querySelectorAll('.asn-seg')]
    assert.deepEqual(radios.map(b => b.textContent.trim()), ['100%', '110%', '125%', '150%'])
    assert.deepEqual(radios.map(b => b.getAttribute('aria-checked')), ['false', 'false', 'true', 'false'])
    radios[3].click()
    assert.deepEqual(m.emitted('pick'), [[{ key: 'uiScale', value: '150' }]])
  } finally { m.unmount() }
})

test('#5943 接線：設定項、存檔欄位、設定指令、後台指令都登記了，重開後讀回同一個值', () => {
  assert.ok(ME_FIELDS_DESKTOP.includes('uiScale'))
  assert.ok(SETTING_OPS.includes('uiScale'))
  const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
  assert.match(read('../../ui/pages/list/list.js'), /case 'uiScale': await setUiScale\(value\)/)
  assert.match(read('../../ui/pages/list/chat-open.mjs'), /uiScale: uiScale\.value/)
  assert.match(read('../../ui/pages/list/startup-prefs.mjs'), /uiScale = ref\(normalizeUiScale\(savedMe\.uiScale\)\)/)
  assert.match(read('../../ui/pages/list/startup-prefs.mjs'), /onUiScale\(v => \{ uiScale\.value = normalizeUiScale\(v\) \}\)/)
})

test('#5943 網頁與手機的視窗接口不裝縮放按鍵、不叫介面大小指令：瀏覽器自己的 Ctrl＋加減要留給瀏覽器', async () => {
  const calls = []
  const listened = []
  const orig = host
  setHost({ available: true, hasEvent: false, window: null, invoke: async cmd => { calls.push(cmd) } })
  const doc = globalThis.document
  const add = globalThis.addEventListener
  globalThis.document = { documentElement: { classList: { toggle: () => {} } }, querySelector: () => null }
  globalThis.addEventListener = (type, fn, capture) => listened.push([type, fn, capture])
  try {
    for (const caps of [capsWeb, capsAndroid]) {
      await windowPortsFor(caps, { visibilityState: 'visible', querySelector: () => null }).initFrame()
    }
    assert.deepEqual(calls, [], '網頁與手機不叫後台')
    assert.deepEqual(listened, [], '網頁與手機不攔按鍵')
    await windowPortsFor(capsDesktop).initFrame({ on: () => {}, ready: async () => {} })
    assert.ok(calls.includes('ui_scale_apply'))
    assert.ok(listened.some(([type, , capture]) => type === 'keydown' && capture === true), '電腦才攔')
  } finally { setHost(orig); globalThis.document = doc; globalThis.addEventListener = add }
})
