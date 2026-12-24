import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createVoiceUi } from '../../ui/lib/voice/voice-ui.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { settle } from '../helpers/saved-loc-pane.mjs'
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const MIC = '.tool.icon.mic, .mc-mic'
const SPEAK = '[aria-label="念出這則訊息"]'
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) }

async function pane(caps) {
  const spoken = []
  const m = mountComponent(ChatPane, V => V.reactive({
    friend, log: [{ k: 'them', id: 'a1', text: '早安', t: 1000 }], noBar: true,
    voice: createVoiceUi({
      invoke: async (cmd, args) => { if (cmd === 'tts_speak') spoken.push(args.text); return { mime: 'audio/mpeg', data: '' } },
      createMic: () => ({}), createAudio: () => ({ play: async () => {}, stop() {}, onended: null }), reactive: V.reactive, listens: caps.localSpeech,
    }),
  }))
  await settle(m)
  return { m, spoken }
}

test('#7096 沒有本機語音辨識的平台（網頁）：對話區沒有麥克風鈕，念出訊息的喇叭鈕照舊能按', async () => {
  const { m, spoken } = await pane(capsWeb)
  try {
    assert.equal(m.findAll(MIC).length, 0)
    await m.trigger(m.find(SPEAK), 'click')
    await settle(m)
    assert.deepEqual(spoken, ['早安'])
  } finally { m.unmount() }
})

test('#7096 電腦版：麥克風鈕照舊', async () => {
  const { m } = await pane(capsDesktop)
  try { assert.equal(m.findAll(MIC).length, 2) } finally { m.unmount() }
})

test('#7096 名單頁的語音照平台能力表決定有沒有麥克風', () => {
  assert.match(jsSource('ui/pages/list/chat-open.mjs'), /createVoiceUi\(\{[^}]*listens: caps\.localSpeech \}\)/)
  assert.deepEqual([capsDesktop, capsAndroid, capsWeb].map(c => c.localSpeech), [true, false, false])
})
