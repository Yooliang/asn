import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCallSession } from '../../ui/lib/call/call-session.mjs'
import { createMobileCall } from '../../ui/lib/mobile/mobile-call.mjs'
import { TtsPlayer, speakableText } from '../../ui/lib/voice/tts-player.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const asked = (call, sent) => waitFor(() => sent.length > 0 && call.state.phase === 'waiting', { what: '話送出去、等回信' })
const LOUD = new Float32Array(1600).map((_, i) => 0.4 * Math.sin(i / 4)), QUIET = new Float32Array(1600)

async function desk() {
  const said = [], subs = new Set(), sent = []
  let feed
  const player = new TtsPlayer({
    fetchAudio: async t => ({ audio: t, mime: 'x' }),
    createAudio: t => { const a = { onended: null, stop() {}, play: async () => { said.push(t); setTimeout(() => a.onended?.(), 1) } }; return a },
    onChange: p => subs.forEach(f => f(p)),
  })
  const call = createCallSession({
    mic: { rate: 16000, start: async ({ onChunk }) => { feed = onChunk }, stop: async () => {} }, transcribe: async () => '明天早上九點開會',
    sttStatus: async () => ({ ready: true }), player, onTts: f => (subs.add(f), () => subs.delete(f)), send: t => sent.push(t),
  })
  await call.start([])
  const speak = async () => {
    for (let i = 0; i < 15; i++) feed(QUIET)
    for (let i = 0; i < 20; i++) feed(LOUD)
    for (let i = 0; i < 30; i++) feed(QUIET)
    await asked(call, sent)
  }
  return { call, said, sent, speak }
}

async function phone() {
  const said = [], sent = []
  let emit = () => {}
  const native = {
    available: () => true, micState: () => 'granted', onEvent: f => { emit = f; return () => {} }, requestMic() {}, setActive() {}, start() {}, end() {},
    listen() {}, stopListen() {}, stopSpeak() {}, speak: (id, seg) => { said.push(seg); setTimeout(() => emit({ t: 'tts-done', id }), 1) },
  }
  const call = createMobileCall({ native, send: t => sent.push(t) })
  await call.start([])
  return { call, said, sent, speak: async () => { emit({ t: 'result', text: '明天早上九點開會' }); await asked(call, sent) } }
}

const CASES = [
  ['引用的舊話不念、不上字幕', { text: '↩ 回覆 我：明天早上九點開會\n好，記下了' }, '好，記下了', '好，記下了', ''],
  ['沒有排版符號；編號跟著字；連結只留文字', { text: '**重點**：看 [說明](https://a.example/b_(c)) 與 `npm test`\n\n1. 甲\n2. 乙\n\n| 項目 | 數量 |\n|---|:-:|\n| 甲 | 3 |' }, '重點：看 說明 與 npm test，1. 甲，2. 乙，項目 數量，甲 3', '重點：看 說明 與 npm test，1. 甲，2. 乙，項目 數量，甲 3', ''],
  ['只有程式碼', { text: '```\nnpm test\n```' }, '', '', '對方傳來程式碼，掛斷後在對話裡看。'],
  ['只傳照片', { text: '', photos: [{ id: 'a' }] }, '', '', '對方傳來照片或檔案，掛斷後在對話裡看。'],
]

for (const [name, m, said, shown, note] of CASES) {
  for (const [where, open] of [['電腦', desk], ['手機', phone]]) test(`#7542 ${where}通話：${name}；說完話等回信時，收到就回到聽你說`, async () => {
    const r = await open()
    try {
      await r.speak()
      assert.deepEqual([r.sent.length, r.call.state.phase], [1, 'waiting'])
      r.call.onLog([{ k: 'them', t: Date.now(), id: 'x', ...m }])
      assert.deepEqual([r.call.state.reply, r.call.state.note], [shown, note])
      await waitFor(() => r.call.state.phase === 'listening', { what: '念完回到聽你說' })
      assert.deepEqual([r.said.join(''), r.call.state.phase], [said, 'listening'])
    } finally { await r.call.end() }
  })
}

for (const [where, open] of [['電腦', desk], ['手機', phone]]) test(`#7542 ${where}通話：只傳照片、最後一行寫結束通話，照舊掛斷`, async () => {
  const r = await open()
  await r.speak()
  r.call.onLog([{ k: 'them', t: Date.now(), id: 'x', text: '〔結束通話〕', photos: [{ id: 'a' }] }])
  await waitFor(() => !r.call.state.active, { what: '掛斷' })
  const got = [r.call.state.active, r.call.state.note]
  await r.call.end()
  assert.deepEqual(got, [false, '對方結束了通話。'])
})

test('#7542 按喇叭念也一樣：連結、粗體、表格線；算式和單獨的符號照舊', () => {
  assert.equal(speakableText('看 [說明](https://a.example/b) 這頁，**重點**在這'), '看 說明 這頁，重點在這')
  assert.equal(speakableText('---\n結論\n| 甲 | 乙 |\n| :-- | --: |'), '結論，甲 乙')
  assert.equal(speakableText('2 * 3 [備註] (甲)'), '2乘3 [備註] (甲)')
})
