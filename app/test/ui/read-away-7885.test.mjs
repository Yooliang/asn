import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEventHub } from '../../ui/lib/core/event-hub.mjs'
import { createMobileSpeaker } from '../../ui/lib/mobile/mobile-speak.mjs'
import { bindShellEvents } from '../../ui/lib/mobile/shell-events.mjs'
import { createPhoneVoice, hushWhenAway } from '../../ui/pages/list/phone-voice.mjs'
import { jsSource } from '../helpers/js-module.mjs'

function phone() {
  const win = {}, spoken = []
  const native = { speak: (id, text) => spoken.push(text), stop() {}, onEvent: () => () => {} }
  bindShellEvents(win, createEventHub())
  const speaker = createMobileSpeaker({ native, setTimer: () => 0, clearTimer: () => {} })
  const voice = createPhoneVoice({ prefs: { value: {} }, save() {}, read: native })
  hushWhenAway(win, () => speaker.stop(), voice.stopPreview)
  return { win, spoken, speaker, voice }
}

test('#7885 念到一半切到別的 App：回來時喇叭鈕是可以念，排著的不再念，新的一則照常念', () => {
  const p = phone()
  p.speaker.speakAuto('a', '第一則')
  p.speaker.speakAuto('b', '第二則')
  p.win.__asnFgEvent(false)
  assert.equal(p.speaker.state.tts.phase, 'idle')
  p.win.__asnFgEvent(true)
  p.speaker.speakAuto('c', '第三則')
  assert.deepEqual(p.spoken, ['第一則', '第三則'])
  p.win.__asnFgEvent(true)
  assert.equal(p.speaker.state.tts.phase, 'speaking')
})

test('#7885 試聽到一半切到別的 App：回來時按鈕是「試聽」，按一下就念', () => {
  const p = phone()
  assert.equal(p.voice.preview(), true)
  p.win.__asnFgEvent(false)
  assert.equal(p.voice.view().preview, false)
  assert.equal(p.voice.preview(), true)
  assert.equal(p.spoken.length, 2)
})

test('#7885 清單頁：手機 App 才接，朗讀和試聽一起停', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /if \(caps\.shellVoice\) hushWhenAway\(window, \(\) => readAloud\?\.stop\(\), phoneVoice\.stopPreview\)/)
})
