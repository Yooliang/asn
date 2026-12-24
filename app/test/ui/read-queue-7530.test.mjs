import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TtsPlayer } from '../../ui/lib/voice/tts-player.mjs'
import { createMobileSpeaker } from '../../ui/lib/mobile/mobile-speak.mjs'

const CODE = '```\nconst a = 1\n```'
const tick = () => new Promise(r => setImmediate(r))

function desk({ fail = [], broken = [], mute = [] } = {}) {
  const r = { said: [], errors: [], audios: [] }
  let text = ''
  r.p = new TtsPlayer({
    fetchAudio: async t => { text = t; if (fail.includes(t)) throw new Error('網路斷了'); return { mime: 'audio/mpeg', audio: 'QUJD' } },
    createAudio: () => {
      const mine = text
      if (broken.includes(mine)) throw new Error('壞檔')
      const a = { onended: null, stops: 0, play: async () => { if (mute.includes(mine)) throw new Error('不能播'); r.said.push(mine) }, stop() { a.stops++ } }
      r.audios.push(a)
      return a
    },
    onChange: p => { if (p.error) r.errors.push(p.error) },
  })
  r.end = async () => { r.audios.at(-1).onended?.(); await tick() }
  return r
}

for (const how of ['fail', 'broken', 'mute']) {
  test(`#7530 電腦：第一則念不出來（${how}），後面照順序念完，新來的排在最後`, async () => {
    const r = desk({ [how]: ['一'] })
    for (const t of ['一', '二', '三']) r.p.enqueue(t, t)
    await tick()
    assert.deepEqual([r.said, r.p.key, r.p.phase], [['二'], '二', 'playing'])
    r.p.enqueue('四', '四')
    await r.end(); await r.end(); await r.end()
    assert.deepEqual([r.said, r.p.phase], [['二', '三', '四'], 'idle'])
    assert.equal(r.errors.length, 1)
  })
}

test('#7530 電腦：自動念遇到只有程式碼的就跳過，不跳說明；自己按的照舊說明', async () => {
  const r = desk()
  r.p.enqueue('c0', CODE)
  assert.deepEqual([r.p.phase, r.errors], ['idle', []])
  for (const [k, t] of [['一', '一'], ['c', CODE], ['二', '二']]) r.p.enqueue(k, t)
  await tick(); await r.end()
  assert.deepEqual([r.said, r.errors], [['一', '二'], []])
  await r.p.toggle('c', CODE)
  assert.match(r.p.error, /沒有可以念的文字/)
})

test('#7530 電腦：按停止之後，還在路上的失敗不會把排隊叫起來，也不跳錯誤', async () => {
  const r = desk({ fail: ['一'] })
  r.p.enqueue('一', '一'); r.p.enqueue('二', '二')
  r.p.stop()
  await tick()
  assert.deepEqual([r.said, r.errors, r.p.phase, r.p.queue.length], [[], [], 'idle', 0])
})

function phone() {
  const n = { spoken: [], stops: 0, speak: (id, text) => { n.spoken.push({ id, text }) }, stop: () => { n.stops++ }, onEvent: f => { n.emit = f; return () => {} } }
  return { n, sp: createMobileSpeaker({ native: n, setTimer: () => 1, clearTimer: () => {} }) }
}

test('#7530 手機：念不出來的、只有程式碼的都跳過，後面照順序念；晚到的舊錯誤不打斷現在這一則', () => {
  const { n, sp } = phone()
  for (const [k, t] of [['一', '第一則。'], ['c', CODE], ['二', '第二則。'], ['三', '第三則。']]) sp.speakAuto(k, t)
  const first = n.spoken[0].id
  n.emit({ t: 'read-error', id: first, message: '語音合成失敗' })
  assert.deepEqual([sp.state.tts.key, n.spoken.at(-1).text, n.stops], ['二', '第二則。', 1])
  n.emit({ t: 'read-error', id: first, message: '語音合成失敗' })
  assert.deepEqual([sp.state.tts.key, n.stops], ['二', 1])
  n.emit({ t: 'read-done', id: n.spoken.at(-1).id })
  assert.equal(sp.state.tts.key, '三')
})

test('#7530 手機：語音引擎整個沒啟動（沒有寫是哪一則）就全部停，畫面說明原因', () => {
  const { n, sp } = phone()
  sp.speakAuto('一', '第一則。'); sp.speakAuto('二', '第二則。')
  n.emit({ t: 'read-error', message: '手機的語音合成引擎沒有啟動' })
  assert.deepEqual([sp.state.tts.phase, n.spoken.length], ['idle', 1])
  assert.match(sp.state.tts.error, /念不出來/)
})
