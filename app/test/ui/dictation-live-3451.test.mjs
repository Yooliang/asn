import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as mobile from '../../ui/lib/mobile/mobile-dictation.mjs'
import { RELISTEN_MS, BUSY_RELISTEN_MS } from '../../ui/lib/mobile/mobile-call.mjs'
import { VoiceInput } from '../../ui/lib/voice/voice-input.mjs'
import { createVoiceUi } from '../../ui/lib/voice/voice-ui.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { settle } from '../helpers/saved-loc-pane.mjs'
import { build } from '../audio-helpers.mjs'
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { createMobileDictation, DICT_NOTES, DICT_STALL_MS, DICT_BUSY_TRIES } = mobile

function fakeNative() {
  let handler = null
  const n = {
    calls: [],
    available: () => true,
    micState: () => 'granted',
    requestMic() {},
    listen() { n.calls.push('listen') },
    stopListen() { n.calls.push('stopListen') },
    end() {},
    onEvent(fn) { handler = fn; return () => { handler = null } },
    emit(e) { handler?.(e) },
  }
  return n
}

function dictation() {
  const native = fakeNative()
  const texts = [], timers = new Map()
  let seq = 0
  const d = createMobileDictation({
    native, onText: t => texts.push(t),
    setTimer: (f, ms) => { const id = ++seq; timers.set(id, { f, ms }); return id }, clearTimer: id => timers.delete(id),
  })
  const relisten = () => {
    for (const [id, t] of [...timers]) if (t.ms === RELISTEN_MS || t.ms === BUSY_RELISTEN_MS) { timers.delete(id); t.f() }
  }
  return { native, d, texts, timers, relisten }
}

const listens = n => n.calls.filter(c => c === 'listen').length

test('#3451 手機：還沒講完字就交給畫面；一句講完接著聽，後面的接在前面', async () => {
  const { native, d, texts, relisten } = dictation()
  await d.start()
  native.emit({ t: 'partial', text: '今天天氣' })
  assert.deepEqual(texts, ['今天天氣'])
  native.emit({ t: 'result', text: '今天天氣很好' })
  assert.equal(d.state.phase, 'listening')
  relisten()
  assert.equal(listens(native), 2)
  native.emit({ t: 'partial', text: '我們出去走走' })
  assert.equal(texts.at(-1), '今天天氣很好，我們出去走走')
  native.emit({ t: 'result', text: '我們出去走走吧' })
  relisten()
  native.emit({ t: 'error', kind: 'silence' })
  assert.equal(texts.at(-1), '今天天氣很好，我們出去走走吧')
  assert.equal(d.state.phase, 'listening')
  relisten()
  assert.equal(listens(native), 4)
  assert.equal(d.state.note, '')
})

test('#3451 手機：接著聽時辨識服務忙碌就等一下再試，試滿次數才收掉', async () => {
  const { native, d, texts, relisten } = dictation()
  await d.start()
  native.emit({ t: 'result', text: '第一句' })
  for (let i = 0; i < DICT_BUSY_TRIES; i++) {
    relisten()
    native.emit({ t: 'error', kind: 'busy' })
    assert.equal(d.state.phase, 'listening')
  }
  relisten()
  native.emit({ t: 'error', kind: 'busy' })
  assert.equal(d.state.phase, 'idle')
  assert.equal(d.state.note, DICT_NOTES.busy)
  assert.deepEqual(texts, ['第一句'])
})

test('#3451 手機：等著重新開始聽的空檔按停，不會再偷偷開始聽', async () => {
  const { native, d, relisten } = dictation()
  await d.start()
  native.emit({ t: 'result', text: '第一句' })
  d.stop()
  relisten()
  assert.equal(listens(native), 1)
  assert.equal(d.state.phase, 'idle')
})

test('#3451 手機：聽到一半出錯，已經聽到的字留著並說明原因', async () => {
  const { native, d, texts, relisten } = dictation()
  await d.start()
  native.emit({ t: 'result', text: '第一句' })
  relisten()
  native.emit({ t: 'partial', text: '第二句' })
  native.emit({ t: 'error', kind: 'network' })
  assert.equal(texts.at(-1), '第一句，第二句')
  assert.equal(d.state.phase, 'idle')
  assert.equal(d.state.note, DICT_NOTES.network)
})

test('#3451 手機：保險計時從最後一次聽到字起算，長句不會在中途被收掉', async () => {
  const { native, d, timers } = dictation()
  await d.start()
  const guards = () => [...timers].filter(([, t]) => t.ms === DICT_STALL_MS).map(([id]) => id)
  const [first] = guards()
  native.emit({ t: 'partial', text: '還在講' })
  assert.equal(guards().length, 1)
  assert.notEqual(guards()[0], first)
})

const friend = (id = 'M1/p1') => ({ id, node: 'M1', agent: 'a', nick: '阿藍', engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20) })

async function phonePane() {
  const native = fakeNative()
  let P = null, d = null
  const m = mountComponent(ChatPane, V => (P = V.reactive({
    friend: friend(), log: [], noBar: true, phone: true,
    dictApi: { newDictation: ({ hints, onText } = {}) => (d = createMobileDictation({ hints, onText, native, reactive: V.reactive, setTimer: (f, ms) => { if (ms === RELISTEN_MS) queueMicrotask(f); return 0 }, clearTimer: () => {} })) },
  })))
  await settle(m)
  const box = () => m.find('textarea')
  const type = async text => { await m.trigger(box(), 'input', { value: text }); await settle(m) }
  const press = async () => { await m.trigger(m.find('[aria-label="語音輸入"]'), 'click'); await settle(m) }
  const emit = async e => { native.emit(e); await settle(m) }
  return { m, P: () => P, d: () => d, native, box, type, press, emit }
}

test('#3451 手機畫面：邊講邊出現在輸入框，接在原本打的字後面', async () => {
  const p = await phonePane()
  try {
    await p.type('請問')
    await p.press()
    await p.emit({ t: 'partial', text: '明天幾點' })
    assert.equal(p.box().value, '請問明天幾點')
    await p.emit({ t: 'result', text: '明天幾點開會' })
    await p.emit({ t: 'partial', text: '在哪裡' })
    assert.equal(p.box().value, '請問明天幾點開會，在哪裡')
    assert.equal(p.m.emitted('send').length, 0)
  } finally { p.m.unmount() }
})

test('#3451 手機畫面：講到一半自己改字就停聽，改過的字不被蓋掉', async () => {
  const p = await phonePane()
  try {
    await p.press()
    await p.emit({ t: 'partial', text: '明天幾點' })
    await p.type('後天幾點')
    assert.equal(p.d().state.phase, 'idle')
    assert.ok(p.native.calls.includes('stopListen'))
    await p.emit({ t: 'partial', text: '晚到的字' })
    assert.equal(p.box().value, '後天幾點')
  } finally { p.m.unmount() }
})

test('#3451 手機畫面：聽寫中按傳送，送出看得到的字、停聽，輸入框不會被填回去', async () => {
  const p = await phonePane()
  try {
    await p.press()
    await p.emit({ t: 'partial', text: '我到了' })
    await p.m.trigger(p.m.find('form.composer'), 'submit')
    await settle(p.m)
    assert.deepEqual(p.m.emitted('send'), [['我到了']])
    assert.equal(p.d().state.phase, 'idle')
    await p.emit({ t: 'partial', text: '晚到的字' })
    assert.equal(p.box().value, '')
  } finally { p.m.unmount() }
})

test('#3451 手機畫面：換夥伴時，上一位的話不會寫進下一位的輸入框', async () => {
  const p = await phonePane()
  try {
    await p.press()
    await p.emit({ t: 'partial', text: '給第一位' })
    p.P().friend = friend('M1/p2')
    await settle(p.m)
    const left = p.box().value
    assert.equal(p.d().state.phase, 'idle')
    await p.emit({ t: 'partial', text: '晚到的字' })
    assert.equal(p.box().value, left)
  } finally { p.m.unmount() }
})

const RATE = 16000
const chunksOf = take => Array.from({ length: Math.ceil(take.samples.length / 1600) }, (_, i) => take.samples.slice(i * 1600, (i + 1) * 1600))
const sentence = () => build([0.5, 0.003, false], [1.5, 0.1, true], [1.3, 0.003, false])
const tick = () => new Promise(r => setTimeout(r, 0))

function fakeMic() {
  let take = null, kept = []
  const mic = {
    rate: RATE,
    async start({ onChunk } = {}) { kept = []; take = c => (onChunk ? onChunk(c) : kept.push(c)) },
    async stop() {
      const samples = Float32Array.from(kept.flatMap(c => [...c]))
      take = null; kept = []
      return { samples, rate: RATE }
    },
    async say(audio) { for (const c of chunksOf(audio)) take?.(c); for (let i = 0; i < 10; i++) await tick() },
  }
  return mic
}

function desktop(said) {
  const mic = fakeMic(), texts = [], notes = [], failed = []
  const queue = [...said]
  let cancels = 0
  const input = new VoiceInput({
    mic, tailMs: 0, setTimer: () => 0, clearTimer: () => {},
    transcribe: async () => queue.shift() ?? '',
    onText: t => texts.push(t), onNote: (n, fail) => { notes.push(n); if (fail) failed.push(n) }, onCancelRecognize: () => { cancels++ },
  })
  return { mic, input, texts, notes, failed, cancels: () => cancels }
}

test('#3451 電腦：停頓一下就先把那一句辨識出來，錄音不中斷', async () => {
  const r = desktop(['第一句', '第二句'])
  await r.input.toggle()
  await r.mic.say(sentence())
  assert.deepEqual(r.texts, ['第一句'])
  assert.equal(r.input.state, 'recording')
  await r.mic.say(build([1.5, 0.1, true]))
  assert.equal(await r.input.toggle(), '第一句第二句')
  assert.deepEqual(r.texts, ['第一句', '第二句'])
  assert.equal(r.input.state, 'idle')
})

test('#3451 電腦：講完停一下再按結束，不會多報「說話時間太短」或「沒聽到聲音」', async () => {
  for (const said of [['第一句'], ['']]) {
    const r = desktop(said)
    await r.input.toggle()
    await r.mic.say(sentence())
    await r.input.toggle()
    assert.equal(r.notes.at(-1), said[0] ? '' : '沒聽到聲音。')
  }
})

test('#3451 電腦：分句辨識中按 Esc，請後端結束辨識，晚到的字不放進去', async () => {
  let release
  const r = desktop([])
  r.input.transcribe = () => new Promise(res => { release = res })
  await r.input.toggle()
  await r.mic.say(sentence())
  await r.input.cancel()
  release('晚到的字')
  await tick()
  assert.equal(r.cancels(), 1)
  assert.deepEqual(r.texts, [])
})

const deskVoice = (mic, queue, reactive) => createVoiceUi({
  invoke: async cmd => (cmd === 'stt_status' ? { ready: true } : cmd === 'stt_transcribe' ? queue.shift() : undefined),
  listen: async () => {},
  createMic: () => mic,
  createAudio: () => ({ play: async () => {}, stop() {}, onended: null }),
  reactive,
})

test('#3451 電腦語音功能：另一個面板按麥克風只會停止，這一輪的字全部留在按開始的那個面板', async () => {
  const mic = fakeMic(), a = [], b = []
  const ui = deskVoice(mic, ['第一句', '第二句'])
  await ui.toggleMic(t => a.push(t))
  await mic.say(sentence())
  await mic.say(build([1.5, 0.1, true]))
  await ui.toggleMic(t => b.push(t))
  assert.deepEqual(a, ['第一句', '第二句'])
  assert.deepEqual(b, [])
})

async function deskPane(mic, queue) {
  let ui = null, P = null
  const m = mountComponent(ChatPane, V => (P = V.reactive({ friend: friend(), log: [], noBar: true, voice: (ui = deskVoice(mic, queue, V.reactive)) })))
  await settle(m)
  const box = () => m.find('textarea')
  const press = async () => { await m.trigger(m.find('.mc-mic') ?? m.find('.tool.icon.mic'), 'click'); for (let i = 0; i < 10; i++) await tick(); await settle(m) }
  const say = async audio => { await mic.say(audio); await settle(m) }
  return { m, P: () => P, ui: () => ui, box, press, say }
}

test('#3451 電腦畫面：換夥伴就停止聽寫，下一句不會寫進新夥伴的輸入框', async () => {
  const p = await deskPane(fakeMic(), ['給第一位', '晚到的字'])
  try {
    await p.press()
    await p.say(sentence())
    p.P().friend = friend('M1/p2')
    await settle(p.m)
    const left = p.box().value
    assert.equal(p.ui().state.mic.phase, 'idle')
    assert.equal(p.ui().state.note, '')
    await p.say(sentence())
    assert.equal(p.box().value, left)
  } finally { p.m.unmount() }
})

test('#3451 電腦：某一句沒辨識出來當場說、原文寫進記錄，下一句成功就回到聆聽中', async () => {
  for (const first of [new Error('辨識程式沒有回應'), '']) {
    const r = desktop([]), logs = []
    let n = 0
    r.input.log = t => logs.push(t)
    r.input.transcribe = async () => {
      if (++n > 1) return '第二句'
      if (first instanceof Error) throw first
      return first
    }
    await r.input.toggle()
    await r.mic.say(sentence())
    assert.equal(r.notes.at(-1), '剛才那一句沒辨識出來，可以再說一次。')
    assert.equal(r.failed.at(-1), r.notes.at(-1))
    assert.equal(r.input.state, 'recording')
    if (first) assert.ok(logs.some(t => t.includes('辨識程式沒有回應')))
    await r.mic.say(sentence())
    assert.match(r.notes.at(-1), /聆聽中/)
    await r.input.cancel()
  }
})

test('#3451 電腦：中間某一句失敗、後面成功，按結束說白話，原文不攤在畫面上', async () => {
  const r = desktop([])
  let n = 0
  r.input.log = () => {}
  r.input.transcribe = async () => { if (++n === 1) throw new Error('engine died'); return '第二句' }
  await r.input.toggle()
  await r.mic.say(sentence())
  await r.mic.say(sentence())
  assert.equal(await r.input.toggle(), '第二句')
  assert.equal(r.notes.at(-1), '有一句沒辨識出來，可以再說一次。')
  assert.equal(r.failed.at(-1), r.notes.at(-1))
  assert.deepEqual(r.notes.filter(t => t.includes('engine died')), [])
})

test('#3451 電腦：最後那一段自己失敗，按結束照舊說原因', async () => {
  const r = desktop([])
  let n = 0
  r.input.log = () => {}
  r.input.transcribe = async () => { if (++n === 1) return '第一句'; throw new Error('辨識程式沒有回應') }
  await r.input.toggle()
  await r.mic.say(sentence())
  await r.mic.say(build([1.5, 0.1, true]))
  await r.input.toggle()
  assert.equal(r.notes.at(-1), '辨識程式沒有回應')
  assert.equal(r.failed.at(-1), '辨識程式沒有回應')
})

test('#3451 電腦畫面：錄音中把輸入框刪光，停止錄音並說明', async () => {
  const p = await deskPane(fakeMic(), ['我到了'])
  try {
    await p.press()
    await p.say(sentence())
    await p.m.trigger(p.box(), 'input', { value: '' })
    await settle(p.m)
    assert.equal(p.ui().state.mic.phase, 'idle')
    assert.equal(p.ui().state.note, '輸入框清空了，已停止錄音。')
    assert.ok(p.m.container.textContent.includes('輸入框清空了，已停止錄音。'))
  } finally { p.m.unmount() }
})

test('#3451 電腦畫面：手動刪光過一次之後再傳送，照樣不提示', async () => {
  const p = await deskPane(fakeMic(), ['第二次'])
  try {
    await p.m.trigger(p.box(), 'input', { value: '先打的字' })
    await p.m.trigger(p.box(), 'input', { value: '' })
    await settle(p.m)
    await p.press()
    await p.say(sentence())
    await p.m.trigger(p.m.find('form.composer'), 'submit')
    await settle(p.m)
    assert.equal(p.ui().state.mic.phase, 'idle')
    assert.equal(p.ui().state.note, '')
  } finally { p.m.unmount() }
})

test('#3451 電腦：切句後按結束只補辨識剩下那一段，送過的聲音不再送', async () => {
  const sizes = []
  const r = desktop([])
  r.input.transcribe = async wav => { sizes.push(wav.length); return `句${sizes.length}` }
  await r.input.toggle()
  await r.mic.say(sentence())
  await r.mic.say(build([1.5, 0.1, true]))
  await r.input.toggle()
  assert.equal(sizes.length, 2)
  assert.ok(sizes[1] < sizes[0] * 1.5, `第二段長度 ${sizes[1]}，第一段 ${sizes[0]}`)
})

test('#3451 電腦畫面：錄音中按傳送就停止聽寫，下一句不會落進空框', async () => {
  const p = await deskPane(fakeMic(), ['我到了', '晚到的字'])
  try {
    await p.press()
    await p.say(sentence())
    assert.equal(p.box().value, '我到了')
    await p.m.trigger(p.m.find('form.composer'), 'submit')
    await settle(p.m)
    assert.deepEqual(p.m.emitted('send'), [['我到了']])
    assert.equal(p.ui().state.mic.phase, 'idle')
    assert.equal(p.ui().state.note, '')
    await p.say(sentence())
    assert.equal(p.box().value, '')
  } finally { p.m.unmount() }
})

test('#3451 電腦畫面：按開始的那個視窗關掉，錄音跟著停', async () => {
  const p = await deskPane(fakeMic(), ['晚到的字'])
  await p.press()
  assert.equal(p.ui().state.mic.phase, 'recording')
  p.m.unmount()
  await tick()
  assert.equal(p.ui().state.mic.phase, 'idle')
  assert.equal(p.ui().state.note, '')
})

test('#3451 電腦語音功能：每一句都交給按下麥克風的那個面板', async () => {
  const mic = fakeMic(), got = []
  const ui = deskVoice(mic, ['第一句', '第二句'])
  await ui.toggleMic(t => got.push(t))
  await mic.say(sentence())
  await mic.say(sentence())
  assert.deepEqual(got, ['第一句', '第二句'])
  await ui.cancelMic()
})
