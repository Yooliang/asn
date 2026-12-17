import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { renderToString as ssrRender } from 'vue/server-renderer'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { TERM_FIXED_NOTE, TERM_FIXED_OFF_NOTE, TERM_FIXED_MISSING_NOTE, TERM_FETCH_FETCHING_NOTE, TERM_FETCH_FAIL_NOTES, termFixedProblem } from '../../ui/lib/term/term-server-setting.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const fixed = (o = {}) => ({ termServerFixed: true, termServerSupported: true, termServer: true, termServerActive: true, termServerMissing: false, termServerLocked: false, termFetch: '', termFetchKind: '', termFetchDetail: '', busy: false, ...o })
const render = async bridge => {
  globalThis.Vue = Vue
  const st = { closeTo: 'tray', trayOk: true, autostart: { supported: false }, bridge, accounts: { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', trustOwn: false, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } } }
  return ssrRender(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st, catKey: 'window' }) }))
}

test('#4972 Linux 不顯示開關，只寫夥伴開在哪裡', async () => {
  const html = await render(fixed())
  assert.ok(html.includes(TERM_FIXED_NOTE))
  assert.ok(!html.includes('夥伴共用同一個終端服務'))
  assert.ok(!html.includes('data-term-fixed-problem'))
})

test('#4972 缺元件、下載中、下載失敗、被系統設定關掉，畫面都說得出來', async () => {
  const cases = [
    [{ termServerMissing: true }, TERM_FIXED_MISSING_NOTE, false],
    [{ termServerMissing: true, termFetch: 'fetching' }, TERM_FETCH_FETCHING_NOTE, false],
    [{ termServerMissing: true, termFetch: 'failed', termFetchKind: 'network' }, TERM_FETCH_FAIL_NOTES.network, true],
    [{ termServerMissing: true, termFetch: 'failed', termFetchKind: 'unsupported' }, TERM_FETCH_FAIL_NOTES.unsupported, false],
    [{ termServerActive: false }, TERM_FIXED_OFF_NOTE, false],
  ]
  for (const [state, text, retry] of cases) {
    const html = await render(fixed(state))
    assert.ok(html.includes(text), text)
    assert.equal(/<button[^>]*>(<!--[^>]*-->)*重試/.test(html), retry, text)
  }
})

test('#4972 電腦上已經找得到元件時，不拿舊的下載失敗紀錄嚇人', () => {
  assert.equal(termFixedProblem(fixed({ termFetch: 'failed', termFetchKind: 'network' })).text, '')
  assert.equal(termFixedProblem(null).text, '')
})

test('#4972 後端的固定開欄位一路帶到設定頁', () => {
  assert.ok(srcModule('bridge/mod.rs').includes('term_server_fixed: cfg!(linux_term)'))
  const list = jsSource('ui/pages/list/list.js')
  assert.ok(list.includes('termServerFixed: s.term_server_fixed === true'))
  assert.ok(list.includes('termServerFixed: bridge.termServerFixed'))
})

test('#4972 夥伴開在哪裡那句自己成一列，不黏在上一個開關底下像它的說明', async () => {
  const html = await render(fixed())
  assert.match(html, new RegExp(`<div class="asn-row"[^>]*data-term-fixed[^>]*><div class="asn-row-label"><span>${TERM_FIXED_NOTE}</span>`))
})

test('#4972 啟動方式讓終端服務被擋下時講真正的原因，不說成被系統設定關掉', async () => {
  const why = '這次的啟動方式會讓夥伴跟著 ASN 一起關閉，所以夥伴開在一般視窗'
  const html = await render(fixed({ termServerActive: false, termServerWhy: why }))
  assert.ok(html.includes('這次的啟動方式會讓夥伴跟著 ASN 一起關閉'))
  assert.ok(!html.includes(TERM_FIXED_OFF_NOTE))
})
