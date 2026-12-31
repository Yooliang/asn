import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ADD_TEXT, createAddDevice } from '../../ui/lib/account/add-device.mjs'
import { AsnAddDevice } from '../../ui/parts/add-device.mjs'
import { AsnVoicePanel, VOICE_PANEL_TEXT, voiceItems } from '../../ui/parts/voice-panel.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { webUnsupported } from '../../ui/lib/web/web-errors.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'

const flowOf = (caps, reactive = o => o) => {
  const calls = []
  const no = name => async () => { calls.push(name); throw webUnsupported() }
  const api = { list: caps === capsWeb ? no('list') : async () => { calls.push('list'); return { nodes: [] } }, peek: no('peek'), approve: no('approve'), claim: no('claim'), create: no('create'), revoke: no('revoke') }
  return { calls, flow: createAddDevice({ api, reactive, status: async () => ({ signed_in: true }), copy: async () => {}, read: async () => '', openUrl: async () => {}, cloudAdd: caps.cloudAdd }) }
}

test('#7109 網頁版打開設備頁不會跳出「網頁版還沒有這個功能」，也不去問讀不到的雲端清單', async () => {
  const web = flowOf(capsWeb)
  await web.flow.load()
  assert.equal(web.flow.state.listMsg, '')
  assert.equal(web.flow.state.signedIn, true)
  assert.deepEqual(web.calls, [])
  const pc = flowOf(capsDesktop)
  await pc.flow.load()
  assert.deepEqual(pc.calls, ['list'])
})

function page(caps, kind) {
  let flow, cancelled = 0
  const m = mountComponent({
    template: '<asn-add-device :flow="flow" @cancel="gone"></asn-add-device>',
    components: { AsnAddDevice },
    setup: () => { flow = flowOf(caps, globalThis.Vue.reactive).flow; flow.start(kind); return { flow, gone: () => { cancelled++ } } },
  })
  return { m, flow, cancelled: () => cancelled }
}

test('#7109 網頁版按「＋雲端代理」「＋雲端設備」一開始就說要到手機或電腦加，沒有步驟也沒有「下一步」', async () => {
  for (const kind of ['agent', 'host']) {
    const p = page(capsWeb, kind)
    try {
      const said = p.m.find('.ad-elsewhere').textContent
      assert.match(said, /手機或電腦/)
      assert.ok(said.includes(ADD_TEXT.buttons[kind]))
      for (const s of ['.ad-steps', '.ad-next', '.ad-way-password']) assertNoEl(p.m, s)
      await p.m.trigger(p.m.find('.ad-done'), 'click')
      assert.equal(p.flow.state.page, '')
      assert.equal(p.cancelled(), 1)
    } finally { p.m.unmount() }
  }
})

test('#7109 電腦與手機照舊看到步驟與「下一步」；網頁版「＋一般設備」照舊能開下載頁', () => {
  for (const caps of [capsDesktop, capsAndroid]) for (const kind of ['agent', 'host']) {
    const p = page(caps, kind)
    try { assertNoEl(p.m, '.ad-elsewhere'); assert.ok(p.m.find('.ad-steps')); assert.ok(p.m.find('.ad-next')) } finally { p.m.unmount() }
  }
  const p = page(capsWeb, 'pc')
  try { assertNoEl(p.m, '.ad-elsewhere'); assert.ok(p.m.find('.ad-download')) } finally { p.m.unmount() }
})

test('#7109 名單頁把這個平台能不能加雲端交給流程', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /createCloudClaim\(\{ api: cloudApi, reactive, cloudAdd: caps\.cloudAdd \}\)/)
  assert.match(jsSource('ui/lib/account/cloud-claim.mjs'), /createAddDevice\(\{[^}]*\bcloudAdd \}\)/)
})

function voiceSays(caps, over) {
  const m = mountComponent(AsnVoicePanel, { items: voiceItems(caps), cfg: { tts_voice: '', tts_auto: false, stt_lang: 'zh', stt_model: 'small' }, voices: null, enabled: true, ...over })
  try { return m.findAll('small[role="status"]').map(el => el.textContent).join('') } finally { m.unmount() }
}

test('#7109 念出還沒啟用時不寫「正在讀」；網頁版讀清單時不說「這支手機」，手機照舊', () => {
  assert.equal(voiceSays(capsWeb, { enabled: false }), '')
  assert.equal(voiceSays(capsWeb, {}), VOICE_PANEL_TEXT.loadingAny)
  assert.equal(voiceSays(capsWeb, { voices: [] }), VOICE_PANEL_TEXT.noneAny)
  for (const k of ['loadingAny', 'noneAny']) assert.doesNotMatch(VOICE_PANEL_TEXT[k], /手機/)
  assert.equal(voiceSays(capsAndroid, {}), VOICE_PANEL_TEXT.loadingVoices)
  assert.equal(voiceSays(capsAndroid, { voices: [] }), VOICE_PANEL_TEXT.noVoices)
})
