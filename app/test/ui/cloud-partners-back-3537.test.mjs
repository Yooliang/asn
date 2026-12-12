import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CHANNEL_NAME_MAX, cleanPartnerName } from '../../ui/lib/account/cloud-channels.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const SLOT = { node: 't5-cloud1', label: 'Claude 雲端-AB12' }
const LIST = { channels: [{ key: 'main', name: 'Claude', self: false, joined: null }] }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

test('#3537 手機「加入夥伴」抽屜掛在頁面記錄的 sheet 上，返回鍵先收抽屜（照配對抽屜的寫法）', () => {
  const sw = read('../../ui/pages/m/use-account-switch.mjs')
  assert.match(sw, /const partnersBack = bindSheetBack\(\{ record: 'partners', nav, push: sheet => go\(\{ tab: nav\.tab, sheet \}\), gate: fourthNav, isOpen: \(\) => claimFlow\.partners\.state\.open, onBack: \(\) => claimFlow\.partners\.hide\(\) \}\)/)
  assert.match(sw, /const openPartners = b => \{\s*if \(!partnersBack\.open\(\)\) return\s*claimFlow\.partners\.show\(b\)/)
  assert.match(sw, /claimFlow, openClaim, openPartners,/, '模組要交出 openPartners')
  const m = read('../../ui/pages/m/m.js')
  assert.equal((m.match(/claimFlow, openClaim, openPartners,/g) || []).length, 2, 'm.js 的取出與 setup 回傳都要有 openPartners，模板才拿得到')
  const html = read('../../ui/pages/m/m.html')
  assert.match(html, /<asn-account-card [^\n]*@partners="openPartners"/)
  assert.doesNotMatch(html, /claimFlow\.partners\.show/, '手機不再直接開抽屜、略過返回鍵')
})

test('#3537 名字欄上限和規則同一個數字（CHANNEL_NAME_MAX），不再各寫一份', async () => {
  assert.equal(CHANNEL_NAME_MAX, 40)
  assert.equal(cleanPartnerName('字'.repeat(CHANNEL_NAME_MAX)), '字'.repeat(CHANNEL_NAME_MAX), '剛好上限可以')
  assert.equal(cleanPartnerName('字'.repeat(CHANNEL_NAME_MAX + 1)), '', '多一個字就不行')
  const api = { channels: async () => LIST, invite: async () => ({}) }
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnCloudClaim, Vue => {
      const flow = createCloudClaim({ api: { ...api, peek: async () => ({}), claim: async () => ({}) }, reactive: Vue.reactive })
      flow.partners.show(SLOT)
      return { flow, layout }
    })
    try {
      await settle(m)
      await m.trigger(m.document.querySelector('.cch-bring'), 'click')
      await m.nextTick()
      assert.equal(m.document.querySelector('.cch-input').getAttribute('maxlength'), String(CHANNEL_NAME_MAX), layout)
    } finally { m.unmount() }
  }
  assert.doesNotMatch(read('../../ui/parts/cloud-claim.mjs'), /:maxlength="\d+"/)
})

test('#3537 清單頁窄版（電腦的 split）：設定面板收得到加入夥伴的子流程，只掛一份框；框的 ✕ 與 Esc 關得掉', async () => {
  const html = read('../../ui/pages/list/list.html')
  assert.equal((html.match(/<asn-cloud-claim /g) || []).length, 1, '清單頁只掛一份')
  assert.match(html, /<settings-panel v-if="narrowSet\.panel"[^\n]*:cloud-claim="cloudClaim"/, '窄版的設定面板拿得到配對流程')
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /@partners="b => cloudClaim\.partners\.show\(b\)"/)
  const flowOf = Vue => createCloudClaim({ api: { channels: async () => LIST, invite: async () => ({}), peek: async () => ({}), claim: async () => ({}) }, reactive: Vue.reactive })
  for (const how of ['x', 'esc']) {
    let flow
    const m = mountComponent(AsnCloudClaim, Vue => { flow = flowOf(Vue); flow.partners.show(SLOT); return { flow, layout: 'split' } })
    try {
      await settle(m)
      assert.equal(flow.partners.state.open, true)
      if (how === 'x') await m.trigger(m.document.querySelector('.dlg-x'), 'click')
      else m.document.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await settle(m)
      assert.equal(flow.partners.state.open, false, how)
    } finally { m.unmount() }
  }
})

test('#3537 名字欄按 Enter：中文輸入法選字中（isComposing）不送出，選好再按才送；電腦與手機同一份', async () => {
  for (const layout of ['split', 'stack']) {
    const calls = []
    const api = { channels: async () => LIST, invite: async (...a) => { calls.push(a); return { id: 'n1', name: a[2], join_code: 'CODE-1', expires_at: 'x' } }, peek: async () => ({}), claim: async () => ({}) }
    const m = mountComponent(AsnCloudClaim, Vue => {
      const flow = createCloudClaim({ api, reactive: Vue.reactive })
      flow.partners.show(SLOT)
      return { flow, layout }
    })
    try {
      await settle(m)
      await m.trigger(m.document.querySelector('.cch-bring'), 'click')
      await m.nextTick()
      const input = m.document.querySelector('.cch-input')
      const press = isComposing => input.dispatchEvent(new m.window.KeyboardEvent('keydown', { key: 'Enter', isComposing, bubbles: true, cancelable: true }))
      press(true)
      await settle(m)
      assert.equal(calls.length, 0, `${layout}：選字中按 Enter 不能送出`)
      press(false)
      await settle(m)
      assert.equal(calls.length, 1, `${layout}：選好字再按 Enter 才送出`)
    } finally { m.unmount() }
  }
})

test('#3537 頻道很長、夥伴名字很長時，狀態字收成省略號、游標停上去看得到全文，不撐出橫向捲軸', async () => {
  const css = read('../../ui/parts/style-settings.css')
  assert.match(css, /\.cch-state\{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;[^}]*white-space:nowrap\}/)
  assert.match(css, /\.cch-name\{[^}]*overflow:hidden;text-overflow:ellipsis/)
  const LONG = { channels: [{ key: 'k', name: '很'.repeat(60), self: false, joined: { node: 'n1', name: '長'.repeat(40), state: 'joined' } }] }
  const m = mountComponent(AsnCloudClaim, Vue => {
    const flow = createCloudClaim({ api: { channels: async () => LONG, invite: async () => ({}), peek: async () => ({}), claim: async () => ({}) }, reactive: Vue.reactive })
    flow.partners.show(SLOT)
    return { flow, layout: 'split' }
  })
  try {
    await settle(m)
    const el = m.document.querySelector('.cch-state')
    assert.ok(el.textContent.includes('長'.repeat(40)))
    assert.equal(el.getAttribute('title'), el.textContent.trim())
  } finally { m.unmount() }
})
