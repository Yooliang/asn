import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildPreview } from '../../../web/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../web/lib/names.mjs'
import { DATA_JS, stepsJs } from '../../../web/lib/page-shim.mjs'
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
  assert.ok(fs.existsSync(path.join(dist, 'demo.html')) && fs.existsSync(path.join(dist, DEMO.url)))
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
