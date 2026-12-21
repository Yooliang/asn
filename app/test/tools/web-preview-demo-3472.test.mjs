import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildPreview } from '../../../site_demo/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../build/lib/scan-names.mjs'
import { FRAME_JS, stepsJs } from '../../../site_demo/lib/page-shim.mjs'
import { aroundHost, framed } from '../helpers/framed.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const built = async (t, prefix) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  return dist
}

const openHome = async (dist, search) => {
  const went = []
  globalThis.location = { search, replace: url => went.push(url) }
  try {
    await import(`${pathToFileURL(path.join(dist, 'demo.js')).href}?open=${encodeURIComponent(search)}`)
  } finally {
    delete globalThis.location
  }
  return went
}

test('#3472 問外框的指令照網址回答：帶 frame=0 就答原生外框，別的指令原樣交下去', async () => {
  const ask = (search, cmd) => framed(FRAME_JS, { extra: { search, window: aroundHost(async c => `原本的 ${c}`) } }).window.__TAURI__.core.invoke(cmd)
  assert.equal(await ask('?skin=aero', 'frame_native'), false)
  assert.equal(await ask('?skin=aero&frame=0', 'frame_native'), true)
  assert.equal(await ask('?frame=0', 'other'), '原本的 other')
})

test('#5724 打開首頁就進主程式：整頁換成清單頁副本、不畫自畫標題列，首頁沒有外殼；固定情境目錄照舊', async t => {
  const dist = await built(t, 'asn-web-home-')
  const read = name => fs.readFileSync(path.join(dist, name), 'utf8')
  const { DEMO } = await import(pathToFileURL(path.join(dist, 'screens.js')).href)
  assert.deepEqual(await openHome(dist, ''), [`${DEMO.url}?frame=0`])
  assert.deepEqual(await openHome(dist, '?skin=line&frame=1&sim=1'), [`${DEMO.url}?skin=line&frame=0`], '只帶外觀過去，舊網址的其他參數不理')
  assert.ok(fs.existsSync(path.join(dist, DEMO.url)))
  assert.match(read('index.html'), /<script type="module" src="demo\.js">/)
  assert.doesNotMatch(read('index.html'), /<(header|aside|iframe|main|a)\b|rel="stylesheet"/, '首頁不該再有控制列、模擬面板、外框或連結')
  assert.match(read('catalog.html'), /<script type="module" src="catalog\.js">/)
  assert.match(read('catalog.html'), /<a class="try" href="\.\/">/)
  assert.equal(fs.existsSync(path.join(dist, 'demo.html')), false)
})

test('#5724 首頁跟網頁版一樣停在主清單：假存檔沒有開著的分頁，帳號的假資料照舊帶著', async t => {
  const dist = await built(t, 'asn-web-landing-')
  const shim = fs.readFileSync(path.join(dist, 'app/fake/demo-home.js'), 'utf8')
  const table = JSON.parse(shim.match(/^\s*const T = (.*);$/m)[1])
  const { session } = JSON.parse(table.store_load.values.me)
  assert.deepEqual(session?.tabs ?? [], [], '打開首頁不可以自己開著設定分頁')
  assert.ok(table.claude_accounts_list.length > 0 && table.acct_roster.accounts.length > 0, '點進設定的帳號頁要看得到假帳號')
})

test('#3166 固定情境收了設備詳情的「授權」分頁：有這一格、頁面副本建得出來，步驟點到授權分頁', async t => {
  const dist = await built(t, 'asn-web-auth-')
  const { SCREENS } = await import(pathToFileURL(path.join(dist, 'screens.js')).href)
  const state = SCREENS.find(s => s.id === 'd-device').states.find(s => s.id === 'auth')
  assert.ok(state, '設備詳情少了「授權」這一格')
  assert.ok(fs.existsSync(path.join(dist, state.url)))
  const shim = fs.readFileSync(path.join(dist, 'app/fake/d-device-auth.js'), 'utf8')
  assert.ok(shim.includes('.dv-tabs .dv-auth-tab') && shim.includes('.dv-auth .dv-acct'))
})

test('#3472 改寬補點：寬度專屬的假回應步驟也要補上，不只按鈕', async () => {
  const dataset = {}
  const { window, post } = framed(stepsJs([{ override: { acct: '窄版的' }, below: 700 }]), { extra: { globals: { document: { documentElement: { dataset }, querySelectorAll: () => [{ getClientRects: () => [1], textContent: '' }] } } } })
  await waitFor(() => dataset.preview === 'ready', { what: '第一次走完步驟' })
  assert.equal(window.__smokeOverride, undefined)
  window.innerWidth = 390
  post({ type: 'preview-resize' })
  await waitFor(() => window.__smokeOverride?.acct === '窄版的', { what: '改窄後補上假回應' })
})
