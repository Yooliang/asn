import { test } from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createBackend } from '../../ui/lib/web/web-backend.mjs'
import { createWebSession } from '../../ui/lib/web/web-session.mjs'
import { createWebHost, WEB_VOICE_STORE } from '../../ui/lib/web/web-host.mjs'
import { WEB_STORE_KEY } from '../../ui/lib/web/web-save-limit.mjs'
import { WEB_LOCAL_COMMANDS, WEB_UNSUPPORTED_COMMANDS } from '../../ui/lib/web/web-commands.mjs'
import { keepsVoiceCfg } from '../../ui/lib/voice/voice-prefs.mjs'
import { voiceItems } from '../../ui/parts/voice-panel.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { jsSource } from '../helpers/js-module.mjs'

globalThis.crypto ??= webcrypto
const BASE = 'https://relay.example.test'
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) } } }

function rig(storage = memory()) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url)
    calls.push({ action: u.searchParams.get('action'), method: init.method ?? 'GET', body: init.body })
    const voices = { enabled: true, default: 'zh-TW-HsiaoChenNeural', voices: [{ id: 'zh-TW-YunJheNeural', label: '雲哲' }] }
    const tts = u.searchParams.get('action') === 'tts'
    return {
      ok: true, status: 200,
      headers: { get: () => (tts ? 'audio/mpeg' : 'application/json') },
      json: async () => voices,
      text: async () => JSON.stringify(voices),
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    }
  }
  const session = createWebSession({ storage: memory() })
  session.setToken('header.payload.secret-signature')
  const backend = createBackend({ base: BASE, session, fetchFn, log: () => {} })
  const host = createWebHost({ storage, backend, base: BASE, fetchFn })
  return { calls, host, storage }
}

const CFG = { tts_voice: 'zh-TW-YunJheNeural', tts_auto: true, stt_lang: 'zh', stt_model: 'small' }

test('#4401 網頁念出設定：沒存過讀到預設值，存了之後讀得回來，換新的主機（重新整理）仍在', async () => {
  const r = rig()
  assert.deepEqual(await r.host.invoke('voice_cfg_get', {}), { tts_voice: '', tts_auto: false, stt_lang: 'zh', stt_model: 'small' })
  await r.host.invoke('voice_cfg_set', { cfg: CFG })
  assert.deepEqual(await r.host.invoke('voice_cfg_get', {}), CFG)
  assert.deepEqual(JSON.parse(r.storage.getItem(WEB_STORE_KEY))[WEB_VOICE_STORE], CFG)
  assert.deepEqual(await rig(r.storage).host.invoke('voice_cfg_get', {}), CFG)
  assert.equal(r.calls.length, 0)
})

test('#4401 網頁念出設定：格式不對就丟白話錯誤、什麼都不寫，原本存的不變', async () => {
  const r = rig()
  await r.host.invoke('voice_cfg_set', { cfg: CFG })
  const before = r.storage.getItem(WEB_STORE_KEY)
  for (const cfg of [null, 'x', [], { tts_voice: 1, tts_auto: true }, { tts_voice: '', tts_auto: 'yes' }, { tts_auto: true }]) {
    await assert.rejects(() => r.host.invoke('voice_cfg_set', { cfg }), /念出設定的格式不對/)
  }
  assert.equal(r.storage.getItem(WEB_STORE_KEY), before)
  assert.deepEqual(await r.host.invoke('voice_cfg_get', {}), CFG)
})

test('#4401 網頁念出設定：存壞的值讀回來退回預設，不丟錯', async () => {
  const storage = memory()
  storage.setItem(WEB_STORE_KEY, JSON.stringify({ [WEB_VOICE_STORE]: { tts_voice: 5, tts_auto: 'x', stt_lang: 'jp' } }))
  assert.deepEqual(await rig(storage).host.invoke('voice_cfg_get', {}), { tts_voice: '', tts_auto: false, stt_lang: 'zh', stt_model: 'small' })
})

test('#4401 網頁念出：用設定裡選的聲音；沒選就不帶聲音；呼叫端指定的優先', async () => {
  const r = rig()
  await r.host.invoke('tts_speak', { text: '你好' })
  assert.deepEqual(JSON.parse(r.calls[0].body), { text: '你好' })
  await r.host.invoke('voice_cfg_set', { cfg: CFG })
  await r.host.invoke('tts_speak', { text: '你好' })
  assert.deepEqual(JSON.parse(r.calls[1].body), { text: '你好', voice: 'zh-TW-YunJheNeural' })
  await r.host.invoke('tts_speak', { text: '你好', voice: 'zh-TW-HsiaoChenNeural' })
  assert.deepEqual(JSON.parse(r.calls[2].body), { text: '你好', voice: 'zh-TW-HsiaoChenNeural' })
})

test('#4401 網頁念出：聲音清單走後台 tts_voices，回的形狀和電腦一樣', async () => {
  const r = rig()
  const out = await r.host.invoke('tts_voices', {})
  assert.deepEqual(Object.keys(out).sort(), ['default', 'enabled', 'voices'])
  assert.equal(r.calls[0].action, 'tts_voices')
})

test('#4401 兩個語音設定指令從「網頁不支援」搬到「網頁本機」，兩張表不重疊', () => {
  for (const c of ['voice_cfg_get', 'voice_cfg_set']) {
    assert.ok(WEB_LOCAL_COMMANDS.includes(c), c)
    assert.ok(!WEB_UNSUPPORTED_COMMANDS.includes(c), c)
  }
})

test('#4401 哪個平台要讀存語音設定：電腦與網頁要，手機走自己的偏好', () => {
  assert.equal(keepsVoiceCfg(capsDesktop), true)
  assert.equal(keepsVoiceCfg(capsWeb), true)
  assert.equal(keepsVoiceCfg(capsAndroid), false)
  assert.equal(keepsVoiceCfg({ ...capsWeb, readAloud: false }), false)
  assert.equal(keepsVoiceCfg(null), false)
})

test('#4401 設定頁的念出項：網頁只有聲音與自動念，兩項都走存語音設定的那個指令，不走手機的偏好', () => {
  assert.deepEqual(voiceItems(capsWeb).map(i => [i.kind, i.token]), [['voice', 'voice-save'], ['auto', 'voice-save']])
  assert.ok(voiceItems(capsAndroid).filter(i => i.kind === 'voice' || i.kind === 'auto').every(i => i.token === 'prefs.voice'))
  assert.ok(voiceItems(capsDesktop).filter(i => i.kind === 'voice' || i.kind === 'auto').every(i => i.token === 'voice-save'))
})

test('#4401 清單頁接線：開頁讀設定、設定頁讀聲音清單都看 keepsVoiceCfg，辨識狀態只在有本機辨識時問', () => {
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /normalizeCfg\(keepsVoiceCfg\(caps\) \? await voiceApi\.cfgGet\(\)/)
  const voice = jsSource('ui/pages/list/use-devices-voice.mjs')
  assert.match(voice, /if \(keepsVoiceCfg\(caps\)\) void refreshVoice\(\)/)
  assert.match(voice, /if \(caps\.localSpeech\) \{ try \{ sttSt\.value = await voiceApi\.sttStatus\(\)/)
})
