import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPhonePlay } from '../../ui/pages/list/phone-play.mjs'
import { PLAY_BUTTON_LABEL, PLAY_WEB_URL, playNewText } from '../../ui/lib/update/play-update.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const ROWS = v => [{ version: v, date: '', lines: [], platforms: ['官網', 'Play'] }]
const box = f => ({ get value() { return f() } })
const STATUS = { tone: '', head: '', lines: [] }

test('createPhonePlay：電腦不給狀態；手機照 Play 版本給新版、最新、讀不到', () => {
  const rel = { phase: 'ok', entries: ROWS('0.3.5') }
  assert.equal(createPhonePlay({ storeUpdate: false, rel, version: () => '0.3.1', open: async () => {}, computed: box }).view.value, null)
  assert.deepEqual(createPhonePlay({ storeUpdate: true, rel, version: () => '0.3.1', open: async () => {}, computed: box }).view.value, { kind: 'new', version: '0.3.5' })
  assert.deepEqual(createPhonePlay({ storeUpdate: true, rel, version: () => '0.3.5', open: async () => {}, computed: box }).view.value, { kind: 'latest' })
  assert.deepEqual(createPhonePlay({ storeUpdate: true, rel: { phase: 'error', entries: [] }, version: () => '0.3.1', open: async () => {}, computed: box }).view.value, { kind: 'unknown' })
})

test('createPhonePlay：開商店用 Play 網址，開不了不丟錯', async () => {
  const urls = []
  createPhonePlay({ storeUpdate: true, rel: {}, version: () => '', open: async u => { urls.push(u) }, computed: box }).open()
  assert.deepEqual(urls, [PLAY_WEB_URL])
  const bad = createPhonePlay({ storeUpdate: true, rel: {}, version: () => '', open: async () => { throw new Error('x') }, computed: box })
  assert.doesNotThrow(() => bad.open())
  await new Promise(r => setTimeout(r, 0))
})

test('清單頁接線：更新頁傳 :play、按鈕送 open-play；設備頁自己那支手機也接 Play', () => {
  const panel = jsSource('ui/lib/settings/settings-panel.mjs')
  assert.match(panel, /<asn-update-panel :items="updateList"[^\n]*:play="st\.play" @open-play="act\('open-play'\)"><\/asn-update-panel>/)
  assert.match(panel, /'open-play'/)
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /createPhonePlay\(\{ storeUpdate: caps\.storeUpdate, rel: releases, version: \(\) => info\.version, open: url => linkApi\.openLink\(url\)/)
  assert.match(list, /play: phonePlay\.view\.value/)
  assert.match(list, /case 'open-play': if \(caps\.storeUpdate\) phonePlay\.open\(\)/)
  assert.equal((list.match(/useDevicePane\(\{[^\n]*playView: phonePlay\.view, openPlay: phonePlay\.open, remote: remoteFlow \}\)/g) ?? []).length, 2)
  assert.match(jsSource('ui/lib/device/use-device-pane.mjs'), /useDeviceUpdate\(\{[^)]*playView, openPlay[^)]*\}\)/)
})

test('設定面板手機版：Play 有新版就畫「到 Play 商店更新」，按下送 open-play', async () => {
  const { mountComponent } = await import('../helpers/render.mjs')
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const m = mountComponent(SettingsPanel, { st: { upd: { checking: false, installing: false, status: STATUS }, log: [], logNote: '', logRetry: false, play: { kind: 'new', version: '0.3.5' } }, catKey: 'update', phone: true, layout: 'stack' })
  try {
    assert.ok(m.findAll('p').some(p => p.textContent === playNewText('0.3.5')))
    const btn = m.findAll('button').find(b => b.textContent.trim() === PLAY_BUTTON_LABEL)
    assert.ok(btn, '要有到 Play 商店更新的鈕')
    await m.trigger(btn, 'click')
    assert.deepEqual((m.emitted('act') ?? []).map(a => a[0]), ['open-play'])
  } finally { m.unmount() }
})
