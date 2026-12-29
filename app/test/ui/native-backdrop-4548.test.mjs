import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const read = p => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8')
const BOOT = read('ui/themes/skin-boot.js')
const cssVar = (file, name) => read(file).match(new RegExp(`--${name}:(#[0-9a-f]{6})`))[1]

function boot(skin, { classes = [], fail } = {}) {
  const painted = [], on = {}, heard = {}, warned = []
  const attrs = {}
  const window = {
    addEventListener: (k, f) => { on[k] = f },
    __TAURI__: {
      event: { listen: (k, f) => { heard[k] = f } },
      webviewWindow: { getCurrentWebviewWindow: () => ({ setBackgroundColor: c => { painted.push(c); return fail ? fail() : Promise.resolve() } }) },
    },
  }
  const document = {
    documentElement: { classList: { contains: c => classes.includes(c) }, setAttribute: (k, v) => { attrs[k] = v } },
    getElementById: () => null,
  }
  vm.runInNewContext(BOOT, { window, document, localStorage: { getItem: () => skin }, console: { warn: (...a) => warned.push(a) } })
  return { painted, attrs, on, heard, warned }
}

test('每套外觀的原生底色等於那套外觀視窗底色（樣式檔裡的值）', () => {
  assert.deepEqual(boot('aero').painted, [cssVar('ui/themes/base/shared-look.css', 'glass-bottom')])
  assert.deepEqual(boot('modern').painted, [cssVar('ui/themes/modern/modern.css', 'glass-bottom')])
  assert.deepEqual(boot('line').painted, [cssVar('ui/themes/line/line.css', 'glass-bottom')])
  assert.deepEqual(boot(null).painted, boot('aero').painted)
})

test('換外觀（別的視窗改、事件通知）時原生底色跟著換', () => {
  const w = boot('aero')
  w.heard['asn:skin']({ payload: 'modern' })
  w.on.storage({ key: 'asnSkin', newValue: 'line' })
  assert.deepEqual(w.painted, [boot('aero').painted[0], boot('modern').painted[0], boot('line').painted[0]])
})

test('透明的提示視窗與安裝進度視窗不塗底色', () => {
  for (const page of ['toast/toast', 'setup-progress/setup-progress', 'quota-widget/quota-widget']) assert.match(read(`ui/pages/${page}.html`), /<html[^>]*class="toast-page"/)
  assert.deepEqual(boot('aero', { classes: ['toast-page'] }).painted, [])
})

test('前端有設原生底色的兩條權限', () => {
  const { permissions } = JSON.parse(read('src-tauri/capabilities/default.json'))
  assert.ok(permissions.includes('core:window:allow-set-background-color'))
  assert.ok(permissions.includes('core:webview:allow-set-webview-background-color'))
})

test('設底色失敗（丟例外或回拒絕）時外觀照套，只記一行警告', async () => {
  const fails = [() => { throw new Error('沒有權限') }, () => Promise.reject(new Error('沒有權限'))]
  for (const fail of fails) {
    const w = boot('modern', { fail })
    w.heard['asn:skin']({ payload: 'line' })
    await new Promise(r => setImmediate(r))
    assert.equal(w.attrs['data-skin'], 'line')
    assert.equal(w.warned.length, 1)
    assert.match(String(w.warned[0]), /原生底色.*沒有權限/)
  }
})
