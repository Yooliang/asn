import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { AsnVoicePanel, VOICE_PANEL_TEXT, voiceItems } from '../../ui/parts/voice-panel.mjs'
import { AsnButton, AsnNote } from '../../ui/lib/core/ui-kit.mjs'

globalThis.Vue = Vue
const DESK = { readAloud: true, localSpeech: true }
const WEB = { readAloud: true }
const PHONE = { readAloud: true, shellVoice: true }
const PICKED = 'zh-TW-YunJheNeural'
const LIST = [{ id: 'zh-TW-HsiaoChenNeural', label: '曉臻（女）' }, { id: PICKED, label: '雲哲（男）' }]
const page = (caps, props) => {
  const app = Vue.createSSRApp({ render: () => Vue.h(AsnVoicePanel, { items: voiceItems(caps), cfg: { tts_voice: PICKED }, ...props }) })
  app.component('asn-button', AsnButton)
  app.component('asn-note', AsnNote)
  return renderToString(app)
}
const voiceSelect = html => /<select[^>]*aria-label="念出訊息的聲音"[^>]*>[\s\S]*?<\/select>/.exec(html)?.[0] ?? ''
const off = select => /^<select[^>]*\sdisabled/.test(select)

test('聲音清單讀不到：電腦與網頁留著現在選的聲音、不能換，並說明怎麼重讀（#7873）', async () => {
  for (const caps of [DESK, WEB]) {
    const html = await page(caps, { voices: null, voicesFailed: true })
    const select = voiceSelect(html)
    assert.match(select, new RegExp(`value="${PICKED}"[^>]*>${VOICE_PANEL_TEXT.voiceKept}<`))
    assert.ok(off(select))
    assert.ok(html.includes(VOICE_PANEL_TEXT.voicesUnread))
    assert.ok(!html.includes(VOICE_PANEL_TEXT.noVoices))
  }
})

test('聲音清單讀到了：列出名稱、可以換，不留讀不到的說明；重讀失敗時舊清單照用（#7873）', async () => {
  for (const voicesFailed of [false, true]) {
    const html = await page(DESK, { voices: LIST, voicesFailed })
    const select = voiceSelect(html)
    assert.ok(!off(select))
    assert.match(select, /雲哲（男）/)
    assert.ok(!select.includes(VOICE_PANEL_TEXT.voiceKept))
    assert.ok(!html.includes(VOICE_PANEL_TEXT.voicesUnread))
  }
})

test('沒選過聲音時讀不到清單，只寫「預設」（#7873）', async () => {
  const select = voiceSelect(await page(DESK, { cfg: {}, voices: null, voicesFailed: true }))
  assert.ok(!select.includes(VOICE_PANEL_TEXT.voiceKept))
  assert.match(select, />預設</)
})

test('手機照舊寫自己的說明（#7873）', async () => {
  const html = await page(PHONE, { voices: [], voicesFailed: true, preview: false })
  assert.ok(html.includes(VOICE_PANEL_TEXT.voicesFailed))
  assert.ok(!html.includes(VOICE_PANEL_TEXT.voicesUnread))
})

test('讀不到時不借用頁面說明那一行，再打開這一頁會重讀（#7873）', () => {
  const src = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  const read = /const refreshVoice = async[\s\S]*?\n    \}/.exec(src('pages/list/use-devices-voice.mjs'))[0]
  assert.match(read, /voicesFailed\.value = false/)
  assert.match(read, /voicesFailed\.value = true/)
  assert.doesNotMatch(read, /voiceMsg/)
  const list = src('pages/list/list.js')
  assert.match(list, /const rereadVoices = \(\) => \{ if \(voicesFailed\.value && keepsVoiceCfg\(caps\) && voicePageShown\(\)\) void refreshVoice\(\) \}/)
  assert.match(list, /watch\(voicePageShown, rereadVoices\)/, '整合視窗：切回這一頁')
  assert.match(list, /if \(c\.kind === 'setting'\) \{ pushSettings\(\); rereadVoices\(\) \}/, '分離視窗：設定視窗重新打開')
})
