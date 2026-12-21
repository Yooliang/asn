import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildPreview } from '../../../site_demo/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../build/lib/scan-names.mjs'
import { DATA_JS, FRAME_JS, stepsJs } from '../../../site_demo/lib/page-shim.mjs'
import { framed } from '../helpers/framed.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

test('#3472 畫面裡收到換狀態的資料：指定的指令換成新回應、通知畫面重讀；別人送的不理', async () => {
  const heard = []
  const invoke = async cmd => `原本的 ${cmd}`
  const { window, post } = framed(DATA_JS, { extra: { window: { __TAURI__: { core: { invoke } }, __smokeListeners: { 'asn:set': [e => heard.push(e.payload)] } } } })
  const ask = async (cmd, args) => JSON.stringify(await window.__TAURI__.core.invoke(cmd, args))
  const data = { claude_accounts_list: [], store_load: { by: 'name', values: { me: '我的' }, fallback: '其他' } }

  post({ type: 'preview-data', data }, { source: {} })
  post({ type: 'preview-data', data }, { origin: 'http://elsewhere.local' })
  assert.equal(await ask('claude_accounts_list'), '"原本的 claude_accounts_list"')
  assert.deepEqual(heard, [])

  post({ type: 'preview-data', data })
  await waitFor(() => heard.length, { what: '通知畫面重讀' })
  assert.equal(JSON.stringify(heard), JSON.stringify([{ op: 'reload' }]))
  assert.equal(await ask('claude_accounts_list'), '[]')
  assert.equal(await ask('store_load', { name: 'me' }), '"我的"')
  assert.equal(await ask('store_load', { name: 'else' }), '"其他"')
  assert.equal(await ask('other'), '"原本的 other"')

  post({ type: 'preview-data', data: {} })
  assert.equal(await ask('claude_accounts_list'), '"原本的 claude_accounts_list"', '換回第一種狀態要回到原本的回應')
})

test('#3472 畫面收到「視窗框」的訊息：問外框的指令跟著答、標題列的開關跟著切；別人送的不理；網址帶 frame=0 一開始就收起來', async () => {
  const classes = new Set()
  const document = { documentElement: { classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) } } }
  const open = search => framed(FRAME_JS, { extra: { search, window: { __TAURI__: { core: { invoke: async cmd => `原本的 ${cmd}` } } }, globals: { document } } })
  const { window, post } = open('?skin=aero')
  const ask = cmd => window.__TAURI__.core.invoke(cmd)
  assert.equal(await ask('frame_native'), false)
  assert.equal(await ask('other'), '原本的 other')
  post({ type: 'preview-frame', show: false })
  assert.equal(await ask('frame_native'), true)
  assert.deepEqual([...classes], ['frame-native'])
  post({ type: 'preview-frame', show: true })
  assert.equal(await ask('frame_native'), false)
  assert.deepEqual([...classes], [])
  post({ type: 'preview-frame', show: false }, { source: {} })
  post({ type: 'preview-frame', show: false }, { origin: 'http://elsewhere.local' })
  assert.equal(await ask('frame_native'), false)
  assert.deepEqual([...classes], [])
  assert.equal(await open('?skin=aero&frame=0').window.__TAURI__.core.invoke('frame_native'), true)
})

test('#3472 清單頁收到重讀指令：帳號清單、額度表、各台回報三份都重讀', async () => {
  const hub = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  const branch = hub.split('\n').find(line => line.trim().startsWith("case 'reload':"))
  assert.ok(branch, 'applySetting 沒有重讀指令')
  const called = []
  const accounts = { refresh: async () => called.push('帳號清單'), refreshRoster: async () => called.push('額度表'), loadReports: async nodes => called.push(`回報 ${nodes}`) }
  await new Function('accounts', 'otherDeviceNodes', `return (async () => { switch ('reload') { ${branch} } })()`)(accounts, () => '別台')
  assert.deepEqual(called, ['帳號清單', '額度表', '回報 別台'])
})

test('#3472 建置出來的示範頁：沒帳號、要重新登入兩種狀態都帶得出和底稿不同的資料', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-demo-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  const { DEMO } = await import(pathToFileURL(path.join(dist, 'screens.js')).href)
  const { variants } = DEMO.pages.find(p => p.key === 'accounts')
  const data = Object.fromEntries(variants.map(v => [v.id, v.data]))
  assert.deepEqual(data.has, {})
  assert.deepEqual(data.none.claude_accounts_list, [])
  assert.ok(Object.keys(data.lost).length > 0, '要重新登入的狀態沒有任何資料，按了畫面不會變')
  assert.ok(fs.existsSync(path.join(dist, DEMO.url)))
})

test('#3496 示範頁「還沒有帳號」只清空帳號：辦公室的回報還在（空清單、有回報時間），設備詳情才不會一直讀取', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-none-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  const { DEMO } = await import(pathToFileURL(path.join(dist, 'screens.js')).href)
  const none = DEMO.pages.find(p => p.key === 'accounts').variants.find(v => v.id === 'none').data
  assert.equal(none.acct_remote_list.by, 'node')
  const office = none.acct_remote_list.values.Q
  assert.deepEqual(office.accounts, [])
  assert.equal(office.asn_online, true)
  assert.ok(Date.parse(office.reported_at) > 0, '辦公室的回報沒有時間，畫面會當成還沒收到回報')
})

test('#3472 首頁是示範頁，固定情境目錄在 catalog.html，兩邊的連結互通、舊的 demo.html 不再產出', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-home-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  const read = name => fs.readFileSync(path.join(dist, name), 'utf8')
  assert.match(read('index.html'), /<script type="module" src="demo\.js">/)
  assert.match(read('index.html'), /<a class="open" href="catalog\.html">/)
  assert.match(read('catalog.html'), /<script type="module" src="catalog\.js">/)
  assert.match(read('catalog.html'), /<a class="try" href="\.\/">/)
  assert.equal(fs.existsSync(path.join(dist, 'demo.html')), false)
})

test('#3166 固定情境收了設備詳情的「授權」分頁：有這一格、頁面副本建得出來，步驟點到授權分頁', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-auth-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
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

test('#3489 建置出來的示範頁：設備授權頁有三種狀態、資料都和底稿不同，檢查走得到那一頁的步驟也在', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-auth-demo-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  const { DEMO } = await import(pathToFileURL(path.join(dist, 'screens.js')).href)
  const page = DEMO.pages.find(p => p.key === 'device-auth')
  assert.ok(page, '示範頁少了設備授權這一頁')
  assert.deepEqual(page.go.map(s => s.text ?? s.click), ['設定', '設備', '詳情', '.dv-tabs .dv-auth-tab'])
  const data = Object.fromEntries(page.variants.map(v => [v.id, v.data]))
  assert.deepEqual(data.reported, {})
  assert.deepEqual(data['no-report'].acct_remote_list.values.Q, { accounts: [], asn_online: false, reported_at: '' })
  assert.equal(data['auth-lost'].acct_remote_list.values.Q.accounts[0].login_failed, true)
})
