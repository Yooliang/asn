import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { onEachGesture } from '../../ui/shells/web-gesture.mjs'
import { createVoiceUi } from '../../ui/lib/voice/voice-ui.mjs'

const made = []
let gesture = false
globalThis.Audio = class {
  constructor() { this.unlocked = false; this.src = ''; this.played = []; made.push(this) }
  async play() {
    if (!this.src) throw Object.assign(new Error('no source'), { name: 'NotSupportedError' })
    if (gesture) this.unlocked = true
    if (!this.unlocked) throw Object.assign(new Error('blocked'), { name: 'NotAllowedError' })
    this.played.push(this.src)
  }
  pause() { this.paused = this.src }
}
let n = 0
const kept = new Map()
URL.createObjectURL = b => { const u = `blob:${++n}`; kept.set(u, b); return u }
URL.revokeObjectURL = u => kept.delete(u)

const { browserAudio, primeAudio } = await import('../../ui/lib/voice/tts-player.mjs')
const B64 = Buffer.from('mp3').toString('base64')
const voiceUi = prime => createVoiceUi({ invoke: async () => ({ mime: 'audio/mpeg', audio: B64 }), createMic: () => ({}), createAudio: browserAudio, prime })
const settle = () => new Promise(r => setTimeout(r, 5))

test('#7332 瀏覽器只讓「按過」的那一個播放器出聲：沒按過就自動念會被擋；按一下之後，收到新訊息也念得出來', async () => {
  const v = voiceUi(primeAudio)
  v.speakAuto('m1', '第一封')
  await settle()
  assert.equal(v.state.tts.error, '無法播放聲音。')
  await primeAudio()
  gesture = true
  const before = made.length
  await Promise.all([primeAudio(), primeAudio()])
  await primeAudio()
  gesture = false
  assert.equal(made.length, before + 1, '連按幾下只準備一個')
  const one = made.at(-1)
  v.speakAuto('m2', '第二封')
  await settle()
  assert.deepEqual([v.state.tts.phase, v.state.tts.error], ['playing', ''])
  assert.equal(made.at(-1), one, '沿用按過的那一個，不再新開')
  one.onended()
  v.speakAuto('m3', '第三封')
  await settle()
  assert.equal(v.state.tts.phase, 'playing')
  assert.equal(one.played.length, 3)
  v.stopSpeaking()
  assert.equal(one.paused, one.src)
  assert.equal(kept.size, 0, '念完、停掉的音檔都放掉')
})

test('#7332 按喇叭鈕的當下就準備好，音檔晚一點才下載完也念得出來', () => {
  const order = []
  const v = createVoiceUi({ invoke: async () => { order.push('下載'); return { mime: 'audio/mpeg', audio: B64 } }, createMic: () => ({}), createAudio: browserAudio, prime: () => order.push('準備') })
  void v.speak('m1', '你好')
  assert.deepEqual(order, ['準備', '下載'])
})

test('#7332 共用一個播放器：晚到的「停止」只停自己那一段，不會把後來念的停掉', async () => {
  const first = browserAudio(B64), one = made.at(-1)
  await first.play()
  const second = browserAudio(B64)
  await second.play()
  one.paused = ''
  first.stop()
  assert.equal(one.paused, '')
  second.stop()
  assert.equal(one.paused, one.src)
})

test('#7332 每一次按、點、打字都補一次：手機切走再回來聲音會被停掉', () => {
  const w = new Window()
  let hits = 0
  onEachGesture(w.document, () => { hits += 1 })
  w.document.body.addEventListener('click', e => e.stopPropagation())
  for (const kind of ['click', 'touchend', 'keydown', 'keydown', 'mousemove']) w.document.body.dispatchEvent(new w.Event(kind, { bubbles: true }))
  assert.equal(hits, 4, '按鈕自己攔下的按也算')
})

test('#7332 接線：只有網頁版接；提示音還沒被允許時不排隊，免得第一次按下去一次全響', () => {
  const read = f => readFileSync(new URL(`../../ui/pages/list/${f}`, import.meta.url), 'utf8')
  assert.match(read('chat-open.mjs'), /if \(isWeb\) onEachGesture\(document, \(\) => \{ wakeSounds\(\); if \(voiceCfg\.tts_auto\) void primeAudio\(\) \}\)/)
  assert.match(read('chat-open.mjs'), /prime: isWeb \? primeAudio : undefined/)
  assert.match(read('startup-prefs.mjs'), /if \(audioCtx\.state !== 'running'\) audioCtx\.resume\(\)/, 'iPhone 切走再回來是 interrupted，不是 suspended')
  assert.match(read('startup-prefs.mjs'), /export const wakeSounds = \(\) => \{ actx\(\) \}/)
  assert.match(read('startup-prefs.mjs'), /if \(!a \|\| \(isWeb && a\.state !== 'running'\)\) return/)
})
