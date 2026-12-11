import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { Window } from 'happy-dom'
import { buildPreview } from '../../../web/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../web/lib/names.mjs'
import { skinJs, stepsJs } from '../../../web/lib/page-shim.mjs'
import { SCREENS } from '../../../web/lib/screens.mjs'

const ORIGIN = 'http://preview.local'
const nap = ms => new Promise(r => setTimeout(r, ms))

test('#3458 目錄頁：換外觀、換版面沿用同一個畫面框並通知裡面；只有換情境才換框', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-live-'))
  const win = new Window({ url: `${ORIGIN}/`, settings: { disableIframePageLoading: true } })
  const before = ['document', 'location', 'history'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)])
  for (const [k] of before) Object.defineProperty(globalThis, k, { value: win[k], configurable: true, writable: true })
  t.after(async () => {
    for (const [k, d] of before) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]
    await win.happyDOM.close()
    fs.rmSync(out, { recursive: true, force: true })
  })
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  win.document.body.innerHTML = fs.readFileSync(path.join(dist, 'index.html'), 'utf8').split('<body>')[1].split('<script')[0]
  await import(pathToFileURL(path.join(dist, 'catalog.js')).href)

  const sent = []
  const frameNow = () => win.document.querySelector('.stage iframe')
  const listen = el => { Object.defineProperty(el, 'contentWindow', { configurable: true, value: { postMessage: (m, origin) => sent.push([m, origin]) } }); return el }
  const press = sel => win.document.querySelector(sel).click()
  const first = listen(frameNow())
  const src = first.getAttribute('src')

  press('.skins button[data-key="modern"]')
  assert.ok(frameNow() === first, '換外觀不可以換掉畫面框')
  assert.equal(first.getAttribute('src'), src, '換外觀不可以改網址重開')
  assert.deepEqual(sent.splice(0), [[{ type: 'preview-skin', skin: 'modern' }, ORIGIN]])
  assert.match(win.document.querySelector('.open').getAttribute('href'), /skin=modern/)

  press('.devices button[data-key="phone"]')
  assert.ok(frameNow() === first, '換版面不可以換掉畫面框')
  assert.equal(win.document.querySelector('.stage .frame').style.width, '392px')
  assert.deepEqual(sent.splice(0), [[{ type: 'preview-resize' }, ORIGIN]])

  press('.devices button[data-key="desk"]')
  assert.equal(win.document.querySelector('.stage .frame').style.width, '')
  sent.splice(0)

  first.onload()
  assert.deepEqual(sent.splice(0), [[{ type: 'preview-skin', skin: 'modern' }, ORIGIN]], '畫面載好時補送目前的外觀')

  press('.menu button:nth-of-type(2)')
  assert.ok(frameNow() !== first, '換情境要換成新的畫面框')
  assert.match(frameNow().getAttribute('src'), /skin=modern/)
})

const framed = (code, { width = 900, extra = {} } = {}) => {
  const parent = {}
  const handlers = []
  const window = { innerWidth: width, parent, ...extra.window }
  vm.runInNewContext(code, {
    window, location: { origin: ORIGIN, search: extra.search ?? '' }, URLSearchParams, setTimeout, console,
    addEventListener: (type, run) => (type === 'message' ? handlers.push(run) : run()),
    ...extra.globals,
  })
  const post = (data, { source = parent, origin = ORIGIN } = {}) => handlers.forEach(run => run({ data, source, origin }))
  return { window, post }
}

test('#3458 畫面裡收到換外觀：走清單頁本來收 asn:set 的那條路，之後讀存檔也是新外觀；別人送的不理', async () => {
  const heard = []
  const stored = new Map()
  const invoke = async () => JSON.stringify({ skin: 'aero' })
  const { window, post } = framed(skinJs(['aero', 'modern', 'line']), {
    extra: {
      search: '?skin=aero',
      window: { __TAURI__: { core: { invoke } }, __smokeListeners: { 'asn:set': [e => heard.push(e.payload)] } },
      globals: { localStorage: { setItem: (k, v) => stored.set(k, v) } },
    },
  })
  const savedSkin = async () => JSON.parse(await window.__TAURI__.core.invoke('store_load', { name: 'me' })).skin
  post({ type: 'preview-skin', skin: 'line' }, { source: {} })
  post({ type: 'preview-skin', skin: 'line' }, { origin: 'http://elsewhere.local' })
  post({ type: 'preview-skin', skin: 'nope' })
  await nap(10)
  assert.deepEqual(heard, [])
  post({ type: 'preview-skin', skin: 'modern' })
  await nap(10)
  assert.equal(JSON.stringify(heard), JSON.stringify([{ op: 'skin', value: 'modern' }]))
  assert.equal(stored.get('asnSkin'), 'modern')
  assert.equal(await savedSkin(), 'modern')
})

test('#3458 畫面裡收到改寬：只補點這個寬度專屬的步驟，不重開', async () => {
  const clicked = []
  const state = SCREENS.flatMap(s => s.states).find(s => s.title === '清單裡有夥伴')
  const dataset = {}
  const found = sel => ({ getClientRects: () => [1], textContent: '', closest: () => ({ textContent: '' }), click: () => clicked.push(sel) })
  const { window, post } = framed(stepsJs(state.steps), { extra: { globals: { document: { documentElement: { dataset }, querySelectorAll: sel => [found(sel)] } } } })
  await nap(50)
  assert.equal(dataset.preview, 'ready')
  assert.deepEqual(clicked, [])
  window.innerWidth = 390
  post({ type: 'preview-resize' }, { source: {} })
  await nap(150)
  assert.deepEqual(clicked, [])
  post({ type: 'preview-resize' })
  await nap(200)
  assert.deepEqual(clicked, ['.m-back'])
})
