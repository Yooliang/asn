import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { MIN_SIZE, SINGLE_PANE_BELOW } from '../../ui/lib/roster/merge.mjs'
import { buildPreview } from '../../../site_demo/build.mjs'
import { GENERIC_FORBIDDEN } from '../../../build/lib/scan-names.mjs'
import { stepsJs } from '../../../site_demo/lib/page-shim.mjs'
import { SCREENS, VIEWS } from '../../../site_demo/lib/screens.mjs'

test('預覽站只收整合版面的桌面頁，手機版那套頁面不再出現；LINE 入口是它自己那一頁、固定現代版', () => {
  const states = SCREENS.flatMap(screen => screen.states.map(state => ({ ...state, liff: screen.id === 'liff', at: `${screen.title}／${state.title}` })))
  assert.ok(states.length > 20, '情境清單不可以是空的')
  assert.equal(new Set(states.map(s => s.at)).size, states.length, '左邊清單不可以有重名的兩格')
  for (const s of states.filter(x => !x.liff)) assert.deepEqual([s.at, s.page, s.me?.winMode], [s.at, 'pages/list/list.html', 'merged'])
  const liff = states.filter(x => x.liff)
  assert.ok(liff.length >= 4)
  for (const s of liff) assert.deepEqual([s.at, s.page, s.skin], [s.at, 'pages/liff/liff.html', 'modern'])
})

test('版面只有桌面與手機、只改寬度：手機窄到桌面版只顯示一欄，仍不小於視窗最小寬', () => {
  assert.deepEqual(VIEWS.map(v => [v.key, v.label]), [['desk', '桌面'], ['phone', '手機']])
  const [desk, phone] = VIEWS
  assert.equal(desk.width, undefined, '桌面版面不鎖寬')
  assert.ok(phone.width < SINGLE_PANE_BELOW, `手機寬 ${phone.width} 要低於單欄門檻 ${SINGLE_PANE_BELOW}`)
  assert.ok(phone.width >= MIN_SIZE.merged.w, `手機寬 ${phone.width} 不可小於整合視窗最小寬 ${MIN_SIZE.merged.w}`)
})

const clicksAt = (width, title) => new Promise((resolve, reject) => {
  const clicked = []
  const dataset = new Proxy({}, { set: (t, k, v) => { t[k] = v; if (k === 'preview') queueMicrotask(() => (v === 'ready' ? resolve(clicked) : reject(new Error(t.previewWhy)))); return true } })
  const found = sel => ({ getClientRects: () => [1], textContent: SCREENS.flatMap(s => s.states).flatMap(s => s.steps).map(s => s.text ?? '').join(''), closest: () => ({ textContent: '辦公室' }), click: () => clicked.push(sel) })
  const state = SCREENS.flatMap(s => s.states).find(s => s.title === title)
  vm.runInNewContext(stepsJs(state.steps), { window: { innerWidth: width }, document: { documentElement: { dataset }, querySelectorAll: sel => [found(sel)] }, setTimeout, console, addEventListener: (type, run) => run() })
})

test('手機寬照窄版的走法：看清單要先返回名單，設定從上方分頁點分類進內頁；桌面寬不多走', async () => {
  const [desk, phone] = [900, VIEWS[1].width]
  assert.deepEqual(await clicksAt(phone, '清單裡有夥伴'), ['.m-back'])
  assert.deepEqual(await clicksAt(desk, '清單裡有夥伴'), [])
  assert.deepEqual(await clicksAt(phone, '想換外觀'), ['.ttab-settings, .m-tabs [data-tab="me"]', '.m-row-btn'])
  assert.deepEqual(await clicksAt(desk, '想換外觀'), [])
})

test('實建：目錄頁讀到兩種版面，每一格都指向同一套桌面頁', async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-views-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  const built = await import(pathToFileURL(path.join(dist, 'screens.js')).href)
  assert.deepEqual(built.VIEWS, [...VIEWS])
  const urls = built.SCREENS.flatMap(s => s.states).map(s => s.url)
  assert.ok(urls.length > 20)
  for (const url of urls) assert.match(url, /^app\/pages\/(list\/p-d|liff\/p-liff)-[a-z-]+\.html$/)
})
