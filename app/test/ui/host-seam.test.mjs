// 主機接縫守門（#1763 F3）：前端讀主機物件（__TAURI__）只准在 ui/lib/core/host.mjs 一處。
// 例外只有 ui/themes/skin-boot.js：它是不經打包的純腳本（classic script，要早於 Vue 套好外觀），不能 import host.mjs，只聽 asn:skin。
// 註解裡出現這個字也算違規（改寫成「不碰主機物件」之類的說法），這樣守門不必去判斷註解。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeHost, host, setHost } from '../../ui/lib/core/host.mjs'
import * as tauri from '../../ui/lib/core/tauri.mjs'

const UI = fileURLToPath(new URL('../../ui', import.meta.url))
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const rel = f => path.relative(UI, f).split(path.sep).join('/')
const all = walk(UI).filter(f => /\.(m?js|html)$/.test(f))
const src = f => fs.readFileSync(f, 'utf8')
const ALLOW = { 'lib/core/host.mjs': '主機接縫本身', 'themes/skin-boot.js': '不經打包的純腳本，不能 import' }

// 與 arch-guard.test.mjs 的 tauriGlobal 同一個樣式：__TAURI__、__TAURI_INTERNALS__、__TAURI_IPC__ 都算
const TAURI_GLOBAL = /\b__TAURI(?:_[A-Z]+)*__\b/
const hasTauri = s => TAURI_GLOBAL.test(s)

test('守門前提：掃得到足夠多的檔案，且 host.mjs 與 skin-boot.js 確實命中樣式（不然守門是空跑）', () => {
  assert.ok(all.length > 50, `只掃到 ${all.length} 個檔`)
  const names = all.map(rel)
  for (const n of Object.keys(ALLOW)) assert.ok(names.includes(n), `找不到 ${n}`)
  assert.ok(hasTauri(src(path.join(UI, 'lib/core/host.mjs'))), 'host.mjs 應該命中主機物件樣式')
  assert.ok(hasTauri(src(path.join(UI, 'themes/skin-boot.js'))), 'skin-boot.js 應該命中主機物件樣式')
})

test('守門樣式：字面、INTERNALS、IPC、括號取值、寫在字串或註解裡都抓得到；名稱只是一部分的不算', () => {
  for (const code of ['globalThis.__TAURI__.core', 'globalThis.__TAURI_INTERNALS__.invoke', 'window.__TAURI_IPC__.x', "globalThis['__TAURI__']", "const s = 'a __TAURI__ here'", '// 讀 __TAURI__ 的註解']) {
    assert.equal(hasTauri(code), true, `要抓到：${code}`)
  }
  assert.equal(hasTauri('const x = my__TAURI__thing'), false)
})

test('除了 lib/core/host.mjs 與 skin-boot.js，ui/ 底下（含註解）都不准出現 __TAURI__ 一類的主機物件', () => {
  const bad = all.filter(f => !(rel(f) in ALLOW)).filter(f => hasTauri(src(f))).map(rel)
  assert.deepEqual(bad, [], `這些檔直接碰了主機物件：${bad.join('、')}（改走 lib/core/tauri.mjs，底層是 lib/core/host.mjs）`)
})

test('tauri.mjs 只 import photo.mjs、plain-errors.mjs、suspended.mjs、event-hub.mjs、host.mjs，不准多；plain-errors.mjs 自己不 import 任何東西', () => {
  const s = src(path.join(UI, 'lib/core/tauri.mjs'))
  const froms = [...s.matchAll(/^\s*import\s[^'"]*from\s*['"]([^'"]+)['"]/gm)].map(m => m[1])
  const bare = [...s.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)].map(m => m[1])
  assert.deepEqual(bare, [])
  assert.deepEqual(froms.sort(), ['../notice/plain-errors.mjs', '../notice/suspended.mjs', '../photo/photo.mjs', './event-hub.mjs', './host.mjs'])
  assert.doesNotMatch(src(path.join(UI, 'lib/notice/plain-errors.mjs')), /^\s*(import|export\s[^=]*\sfrom)\s/m)
})

const fakeRaw = () => {
  const calls = []
  return {
    calls,
    raw: {
      core: { invoke: async (cmd, args) => { calls.push(['invoke', cmd, args]); return { cmd } } },
      event: {
        listen: async (evt, h) => { calls.push(['listen', evt]); h({ event: evt, id: 7, payload: { n: 1 } }); return () => calls.push(['unlisten', evt]) },
        emit: async (evt, payload) => { calls.push(['emit', evt, payload]) },
        emitTo: async (target, evt, payload) => { calls.push(['emitTo', target, evt, payload]) },
      },
      window: { getCurrentWindow: () => ({ startResizeDragging: dir => { calls.push(['resize', dir]); return 'ok' } }) },
    },
  }
}

test('makeHost：invoke 轉送、錯誤原樣丟', async () => {
  const { raw, calls } = fakeRaw()
  const h = makeHost(raw)
  assert.equal(h.available, true)
  assert.deepEqual(await h.invoke('a', { x: 1 }), { cmd: 'a' })
  assert.deepEqual(calls, [['invoke', 'a', { x: 1 }]])
  const boom = makeHost({ core: { invoke: async () => { throw 'denied' } } })
  await assert.rejects(boom.invoke('b'), e => e === 'denied')
})

test('makeHost：listen 的 fn 收到 payload（不是事件物件），回 Promise<unlisten>', async () => {
  const { raw, calls } = fakeRaw()
  const h = makeHost(raw)
  const got = []
  const p = h.listen('evt-a', v => got.push(v))
  assert.ok(p instanceof Promise)
  const off = await p
  assert.deepEqual(got, [{ n: 1 }])
  assert.equal(typeof off, 'function')
  off()
  assert.deepEqual(calls.at(-1), ['unlisten', 'evt-a'])
})

test('makeHost：emit、emitTo 照 Tauri 簽名轉送；window 有就轉 startResizeDragging', async () => {
  const { raw, calls } = fakeRaw()
  const h = makeHost(raw)
  await h.emit('e1', { a: 1 })
  await h.emitTo('chat-1', 'e2', 5)
  assert.deepEqual(calls, [['emit', 'e1', { a: 1 }], ['emitTo', 'chat-1', 'e2', 5]])
  assert.equal(h.window.startResizeDragging('North'), 'ok')
  assert.deepEqual(calls.at(-1), ['resize', 'North'])
  assert.equal(h.hasEvent, true)
})

test('makeHost：emitTo(target, evt, payload) 依序轉給 raw.event.emitTo，參數順序一致', async () => {
  const got = []
  const h = makeHost({ event: { emitTo: async (...args) => { got.push(args) } } })
  await h.emitTo('w1', 'evt', { a: 1 })
  assert.deepEqual(got, [['w1', 'evt', { a: 1 }]])
})

test('makeHost：沒有主機物件時 available 是 false、window 是 null、hasEvent 是 false', () => {
  for (const h of [makeHost(undefined), makeHost({})]) {
    assert.equal(h.available, false)
    assert.equal(h.window, null)
    assert.equal(h.hasEvent, false)
  }
  assert.equal(makeHost({ event: {} }).available, false, '只有事件、沒有 core.invoke 不算有後端')
  assert.equal(makeHost({ event: {} }).hasEvent, true)
})

test('setHost 換掉之後，tauri.mjs 的對外函式走新的 host；換回去就恢復', async () => {
  const calls = []
  const spy = {
    available: true, hasEvent: true, window: { startResizeDragging: d => { calls.push(['resize', d]); return 'r' } },
    invoke: async (c, a) => { calls.push(['invoke', c, a]); return 'v' },
    listen: async (e, f) => { calls.push(['listen', e]); f('P'); return () => {} },
    emit: async (e, p) => { calls.push(['emit', e, p]) },
    emitTo: async (t, e, p) => { calls.push(['emitTo', t, e, p]) },
  }
  const orig = host
  setHost(spy)
  try {
    assert.equal(await tauri.invoke('c1', { k: 1 }), 'v')
    const got = []
    await tauri.listen('ev', v => got.push(v))
    await tauri.emit('e2', 3)
    assert.equal(tauri.resizeFrom('n'), 'r')
    await tauri.openLink('https://x.test')
    assert.deepEqual(got, ['P'])
    assert.deepEqual(calls, [['invoke', 'c1', { k: 1 }], ['listen', 'ev'], ['emit', 'e2', 3], ['resize', 'North'], ['invoke', 'open_link', { url: 'https://x.test' }]])
  } finally { setHost(orig) }
  assert.equal(tauri.openLink('https://x.test'), undefined, '換回去之後（測試環境沒有主機物件）openLink 什麼都不做')
})
