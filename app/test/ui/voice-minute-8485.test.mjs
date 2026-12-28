import test from 'node:test'
import assert from 'node:assert/strict'
import { createVoiceUi } from '../../ui/lib/voice/voice-ui.mjs'
import { GAP_NOTE, MAX_SECONDS } from '../../ui/lib/voice/voice-input.mjs'
import { RATE, build } from '../audio-helpers.mjs'

const FULL = '錄滿一分鐘，先停下來。要繼續請再按一次麥克風。'
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }

async function mic(t, say) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let onChunk = null, n = 0, box = ''
  const ui = createVoiceUi({
    invoke: async cmd => (cmd === 'stt_status' ? { ready: true } : cmd === 'stt_transcribe' ? say(++n) : null),
    createMic: () => ({ rate: RATE, start: async o => { onChunk = o.onChunk }, stop: async () => { onChunk = null; return { samples: new Float32Array(0), rate: RATE } } }),
    createAudio: () => ({}),
  })
  const press = async () => { void ui.toggleMic(x => { box += x }); await flush() }
  const settleEnd = async () => { t.mock.timers.tick(400); await flush() }
  const talk = async (seconds, loud = true) => {
    for (let sec = 0; sec < seconds; sec += 3) {
      const take = build([1.5, loud ? 0.1 : 0.002, loud], [1.5, 0.002, false])
      for (let i = 0; i < take.samples.length; i += 1600) onChunk?.(take.samples.slice(i, i + 1600))
      await flush()
      t.mock.timers.tick(3000)
      await flush()
    }
  }
  await press()
  return { state: ui.state, box: () => box, press, talk, settleEnd }
}

test('#8485 電腦語音輸入：連講超過一分鐘自己停下來時說清楚，再按一次可以接著講', async t => {
  const v = await mic(t, n => `第${n}句。`)
  await v.talk(MAX_SECONDS - 3)
  assert.equal(v.state.mic.phase, 'recording')
  assert.doesNotMatch(v.state.note, /一分鐘/)
  await v.talk(3)
  await v.settleEnd()
  assert.equal(v.state.mic.phase, 'idle')
  assert.equal(v.state.note, FULL)
  assert.equal(v.state.noteFail, false)
  assert.match(v.box(), /第20句。$/)
  await v.press()
  assert.equal(v.state.mic.phase, 'recording')
  await v.talk(3)
  await v.press()
  await v.settleEnd()
  assert.match(v.box(), /第21句。$/)
  assert.equal(v.state.note, '')
})

test('#8485 電腦語音輸入：滿一分鐘時有一句沒辨識出來、或整段沒聲音，兩件事都說', async t => {
  await t.test('有一句失敗', async s => {
    const v = await mic(s, n => { if (n === 2) throw new Error('辨識失敗'); return `第${n}句。` })
    await v.talk(MAX_SECONDS)
    await v.settleEnd()
    assert.equal(v.state.note, FULL + GAP_NOTE)
    assert.equal(v.state.noteFail, true)
  })
  await t.test('整段沒聲音', async s => {
    const v = await mic(s, () => '')
    await v.talk(MAX_SECONDS, false)
    await v.settleEnd()
    assert.equal(v.state.note, `${FULL}沒聽到聲音。`)
  })
})
