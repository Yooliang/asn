import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { windowPortsFor } from '../../ui/shells/window-ports.mjs'

async function openWindow(caps) {
  const heard = [], old = { host, doc: globalThis.document, add: globalThis.addEventListener }
  setHost({ available: true, hasEvent: false, window: null, invoke: async () => {} })
  globalThis.document = { documentElement: { classList: { toggle() {} } }, querySelector: () => null }
  globalThis.addEventListener = (type, fn, capture) => heard.push({ type, fn, capture })
  try { await windowPortsFor(caps, { visibilityState: 'visible', querySelector: () => null }).initFrame({ on() {}, ready: async () => {} }) }
  finally { setHost(old.host); globalThis.document = old.doc; globalThis.addEventListener = old.add }
  return more => {
    const e = { key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, held: false, stopped: false, preventDefault() { this.held = true }, stopPropagation() { this.stopped = true }, stopImmediatePropagation() { this.stopped = true }, ...more }
    for (const h of heard) if (h.type === 'keydown' && h.capture === true) h.fn(e)
    return e
  }
}

test('#7918 電腦版按 F5、Ctrl+R（加 Shift、大寫也算）：頁面不重來，按鍵照樣往下傳給終端', async () => {
  const press = await openWindow(capsDesktop)
  for (const k of [{ key: 'F5' }, { key: 'F5', ctrlKey: true }, { key: 'r', ctrlKey: true }, { key: 'R', ctrlKey: true, shiftKey: true }]) {
    const e = press(k)
    assert.deepEqual([e.held, e.stopped], [true, false], JSON.stringify(k))
  }
})

test('#7918 打字、AltGr、其他快捷鍵不攔', async () => {
  const press = await openWindow(capsDesktop)
  for (const k of [{ key: 'r' }, { key: 'R', shiftKey: true }, { key: 'r', ctrlKey: true, altKey: true }, { key: 'c', ctrlKey: true }, { key: 'F6' }, { key: undefined, ctrlKey: true }]) assert.equal(press(k).held, false, JSON.stringify(k))
})

test('#7918 網頁版與手機不攔：在瀏覽器重新整理照舊', async () => {
  for (const caps of [capsWeb, capsAndroid]) assert.equal((await openWindow(caps))({ key: 'F5' }).held, false)
})

test('#7918 不走共用起手式的兩扇小視窗自己接', () => {
  for (const f of ['askpass', 'setup-progress']) assert.match(readFileSync(new URL(`../../ui/pages/${f}/${f}.js`, import.meta.url), 'utf8'), /^holdPageOnReloadKeys\(\)$/m, f)
})

test('密碼視窗：輸入的字只交給後台，不寫進儲存、網址、記錄、剪貼簿', () => {
  const page = readFileSync(new URL('../../ui/pages/askpass/askpass.js', import.meta.url), 'utf8')
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|clipboard|history\.|location\.(?!search)|console\./)
  assert.match(page, /askpassApi\.answer\(id, payload\)/)
})
