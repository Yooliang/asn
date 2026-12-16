import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SETTING_CATS, catByKey, normalizeCatKey } from '../../ui/lib/settings/settings-cats.mjs'
import { MOBILE_SETTING_KEYS } from '../../ui/lib/mobile/mobile-settings.mjs'
import { VOICE_PANEL_TEXT, voiceItems } from '../../ui/parts/voice-panel.mjs'
import { notifyItems } from '../../ui/parts/notify-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { pushSettingView } from '../../ui/lib/mobile/mobile-push.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const voice = (over = {}) => ({ cfg: { tts_voice: '', tts_auto: false, stt_lang: 'zh', stt_model: 'small' }, enabled: true, voices: [], sttReady: false, installBusy: false, note: '', sttHelp: '還沒下載。', ...over })
const state = (over = {}) => ({ notify: { toast: true, msg: true, nudge: true, file: true }, push: pushSettingView('granted', true), voice: voice(), ...over })
const panel = async (props) => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  return mountComponent(SettingsPanel, { catKey: 'notify', st: state(), ...props })
}
const titles = m => m.findAll('.asn-sec-title').map(e => e.textContent.trim())
const labels = m => m.findAll('.asn-row-label > span').map(e => e.textContent.trim())
const auto = m => m.find(`[role="switch"][aria-label="${VOICE_PANEL_TEXT.auto}"]`)

test('#4568 語音不再是獨立分類，舊的「語音」入口指到提醒與聲音', () => {
  assert.ok(!SETTING_CATS.some(c => c.key === 'voice'))
  assert.ok(!MOBILE_SETTING_KEYS.includes('voice'))
  assert.equal(normalizeCatKey('voice'), 'notify')
  assert.equal(catByKey('voice').title, '提醒與聲音')
})

test('#4568 電腦：同一頁三段，原本兩頁的項目一個不少', async () => {
  const m = await panel({})
  try {
    assert.deepEqual(titles(m), ['提醒', '念出訊息', '語音輸入'])
    const have = labels(m)
    for (const i of notifyItems(capsDesktop)) assert.ok(have.includes(i.label), i.label)
    for (const l of [VOICE_PANEL_TEXT.auto, VOICE_PANEL_TEXT.voice, VOICE_PANEL_TEXT.sttLang, VOICE_PANEL_TEXT.sttModel, VOICE_PANEL_TEXT.sttNeeded]) assert.ok(have.includes(l), l)
    assert.equal(m.findAll('select').length, 3)
    assert.ok(m.findByText(VOICE_PANEL_TEXT.install))
    assert.ok(voiceItems(capsDesktop).length > 0)
  } finally { m.unmount() }
})

test('#4568 用舊的分類鍵打開也畫得出同一頁', async () => {
  const m = await panel({ catKey: 'voice' })
  try { assert.deepEqual(titles(m), ['提醒', '念出訊息', '語音輸入']) } finally { m.unmount() }
})

test('#4568 自動念是開關：打開送 voice-save；沒啟用時變灰、原因直接看得到', async () => {
  const on = await panel({})
  try {
    await on.trigger(auto(on), 'click')
    assert.deepEqual(on.emitted('act'), [['voice-save', { tts_auto: true }]])
    assertNoEl(on, '.asn-row > .asn-note')
  } finally { on.unmount() }
  const off = await panel({ st: state({ voice: voice({ enabled: false }) }) })
  try {
    assert.equal(auto(off).disabled, true)
    assert.equal(off.find('.asn-row > .asn-note').textContent.trim(), VOICE_PANEL_TEXT.disabled)
  } finally { off.unmount() }
})

test('#4568 說明收進「？」，點開才出現；錯誤訊息直接顯示', async () => {
  const m = await panel({ st: state({ voice: voice({ note: '存檔沒成功' }) }) })
  try {
    assert.ok(!m.container.textContent.includes(VOICE_PANEL_TEXT.desktopNote))
    assert.ok(m.container.textContent.includes('存檔沒成功'))
    await m.trigger(m.find(`.asn-help[aria-label="${VOICE_PANEL_TEXT.voice}說明"]`), 'click')
    assert.ok(m.container.textContent.includes(VOICE_PANEL_TEXT.desktopNote))
  } finally { m.unmount() }
})

test('#4568 手機：推播、震動、念出訊息、試聽、語音輸入與麥克風權限都在同一頁', async () => {
  const st = state({ voice: voice({ preview: false, micState: 'ask', micSettings: true, sttHelp: '' }) })
  const m = await panel({ st, phone: true, layout: 'stack' })
  try {
    assert.deepEqual(titles(m), ['提醒', '念出訊息', '語音輸入'])
    const have = labels(m)
    for (const i of notifyItems({ push: capsAndroid.push, vibrate: capsAndroid.vibrate })) assert.ok(have.includes(i.label), i.label)
    for (const l of [VOICE_PANEL_TEXT.auto, VOICE_PANEL_TEXT.voice, VOICE_PANEL_TEXT.sttLang, VOICE_PANEL_TEXT.micRowAsk]) assert.ok(have.includes(l), l)
    assert.ok(m.findByText(VOICE_PANEL_TEXT.preview))
    assert.ok(m.findByText(VOICE_PANEL_TEXT.micSettings))
  } finally { m.unmount() }
})

test('#4568 手機列內的「？」看起來 18px，點得到整個觸控高度', () => {
  const rule = read('parts/parts.css').split('\n').find(l => l.startsWith(':root[data-input="touch"] .asn-row > .asn-help{')) ?? ''
  assert.match(rule, /width:var\(--asn-hit\); height:var\(--asn-hit\)/)
  assert.match(rule, /border-width:calc\(\(var\(--asn-hit\) - 18px\) \/ 2\)/)
  assert.match(rule, /margin:calc\(\(18px - var\(--asn-hit\)\) \/ 2\)/)
})

test('#4568 舊手機頁：語音設定跟著併進提醒與聲音，打開時讀聲音清單', () => {
  const html = read('pages/m/m.html')
  const block = html.slice(html.indexOf(`settingCat === 'notify'`), html.indexOf(`settingCat === 'update'`))
  assert.match(block, /<asn-notify-panel/)
  assert.match(block, /<asn-voice-panel/)
  assert.match(read('pages/m/use-peers-settings.mjs'), /watch\(settingCat, c => \{ if \(c === 'notify'\) void loadVoiceVoices\(\) \}\)/)
})
