import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMobileCall, MAX_SILENT, NOISY_END_TEXT, SILENT_END_TEXT } from '../../ui/lib/mobile/mobile-call.mjs'
import { DICT_STALL_MS, DICT_VOICE_LEVEL, DICT_VOICE_MIN, DICT_VOICE_STALL_MAX_MS, DICT_VOICE_STALL_MS } from '../../ui/lib/mobile/mobile-dictation.mjs'
import { CALL_MARKER, ECHO_GUARD_MS } from '../../ui/lib/call/call-session.mjs'

function make() {
  let handler = null, t = 0, seq = 0
  const timers = new Map(), calls = [], sent = [], logs = []
  const native = {
    available: () => true, micState: () => 'granted', requestMic() {},
    listen() { calls.push('listen') }, stopListen() { calls.push('stopListen') },
    speak() { calls.push('speak') }, stopSpeak() {}, end() {},
    onEvent(fn) { handler = fn; return () => { handler = null } },
  }
  const call = createMobileCall({
    native, send: async text => { sent.push(text) }, log: m => logs.push(m),
    setTimer: (f, ms) => { const id = ++seq; timers.set(id, { f, ms, at: t + ms }); return id }, clearTimer: id => timers.delete(id),
    setTick: () => ++seq, clearTick: () => {}, now: () => t,
  })
  const run = ms => {
    const end = t + ms
    for (;;) {
      const next = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      timers.delete(next[0]); t = next[1].at; next[1].f()
    }
    t = end
  }
  const emit = e => handler?.(e)
  const talk = (ms, v = 0.8) => { for (let i = 0; i < ms; i += 100) { emit({ t: 'level', v }); run(100) } }
  const count = c => calls.filter(x => x === c).length
  const settle = () => new Promise(r => setImmediate(r))
  const waits = new Set([DICT_STALL_MS, DICT_VOICE_STALL_MS, DICT_VOICE_STALL_MS * 2, DICT_VOICE_STALL_MAX_MS])
  const armed = () => [...timers.values()].filter(x => waits.has(x.ms)).length
  return { call, emit, run, talk, count, sent, logs, settle, armed }
}

const said = text => `${CALL_MARKER}\n${text}`

test('#6868 通話中有聲音卻幾秒沒有新的字：停下重新聽，已聽到的字當這一句送出，而且只送一次', async () => {
  const h = make(); await h.call.start()
  assert.equal(h.count('listen'), 1)
  h.emit({ t: 'partial', text: '幫我查一下明天的會議' })
  h.talk(DICT_VOICE_STALL_MS - 100)
  assert.equal(h.count('stopListen'), 0, '還沒到門檻不重開')
  h.talk(300)
  assert.equal(h.count('stopListen'), 1)
  await h.settle()
  assert.deepEqual(h.sent, [said('幫我查一下明天的會議')])
  h.emit({ t: 'result', text: '幫我查一下明天的會議' })
  await h.settle()
  assert.equal(h.sent.length, 1, '停下之後外殼才送來的同一句不再送')
  assert.ok(h.logs.some(l => /重新開始聽/.test(l)), '重開要記一行')
})

test('#6868 一句都還沒聽到就卡住：重新聽，不寄空白、不算成沒人說話；一直沒字就把等待拉長', async () => {
  const h = make(); await h.call.start()
  h.talk(DICT_VOICE_STALL_MS + 200)
  assert.equal(h.count('stopListen'), 1)
  h.run(1000)
  assert.equal(h.count('listen'), 2)
  assert.deepEqual(h.sent, [])
  assert.equal(h.call.state.active, true)
  h.talk(DICT_VOICE_STALL_MS + 200)
  assert.equal(h.count('stopListen'), 1, '第二次等更久')
  h.talk(DICT_VOICE_STALL_MS)
  assert.equal(h.count('stopListen'), 2)
})

test('#6868 整整 60 秒什麼字都沒有：停下重開；安靜時不提早重開', async () => {
  const h = make(); await h.call.start()
  h.talk(DICT_STALL_MS - 200, DICT_VOICE_LEVEL - 0.1)
  assert.equal(h.count('stopListen'), 0, '只有小聲雜音，不用有聲音那道')
  h.talk(400, 0)
  assert.equal(h.count('stopListen'), 1)
  h.run(1000)
  assert.equal(h.count('listen'), 2)
})

test('#6868 辨識一直卡住又沒人說話：每次 60 秒算一次沒聽到，累積到上限就自動掛斷', async () => {
  const h = make(); await h.call.start()
  for (let i = 0; i < MAX_SILENT - 1; i++) h.run(DICT_STALL_MS + 1000)
  assert.equal(h.call.state.active, true)
  h.run(DICT_STALL_MS + 1000)
  assert.equal(h.call.state.active, false)
  assert.equal(h.call.state.note, SILENT_END_TEXT)
  assert.deepEqual(h.sent, [])
})

test('#6868 周遭一直有聲音卻辨識不出字：重開也累計，到上限就掛斷，不會一直重開', async () => {
  const h = make(); await h.call.start()
  let restarts = 0
  while (h.call.state.active && restarts < MAX_SILENT * 3) {
    const before = h.count('stopListen')
    h.talk(1000)
    if (h.count('stopListen') > before) restarts++
  }
  assert.equal(h.call.state.active, false, '一直吵也要能結束')
  assert.equal(restarts, MAX_SILENT)
  assert.equal(h.call.state.note, NOISY_END_TEXT)
  assert.deepEqual(h.sent, [])
})

test('#6868 有一句送出就重新累計，吵雜中偶爾聽得出字的通話不會被掛斷', async () => {
  const h = make(); await h.call.start()
  while (h.count('stopListen') < MAX_SILENT - 1) h.talk(500)
  h.run(1000)
  assert.equal(h.call.state.active, true)
  h.emit({ t: 'result', text: '還在嗎' })
  await h.settle()
  assert.deepEqual(h.sent, [said('還在嗎')])
  h.call.onLog([{ k: 'them', id: 'r1', text: '在' }])
  h.emit({ t: 'tts-done', id: 'c1' })
  h.run(ECHO_GUARD_MS + 10)
  const before = h.count('stopListen')
  while (h.count('stopListen') < before + 3) h.talk(500)
  assert.equal(h.call.state.active, true)
})

test('#6868 上一句正常送出後，下一次卡住不會把上一句再送一次', async () => {
  const h = make(); await h.call.start()
  h.emit({ t: 'partial', text: '查天氣' })
  h.emit({ t: 'result', text: '查天氣' })
  assert.equal(h.armed(), 0, '收到結果就收掉計時')
  await h.settle()
  h.call.onLog([{ k: 'them', id: 'r1', text: '晴天' }])
  h.emit({ t: 'tts-done', id: 'c1' })
  h.run(ECHO_GUARD_MS + 10)
  assert.equal(h.count('listen'), 2)
  h.talk(DICT_VOICE_STALL_MS + 200)
  await h.settle()
  assert.deepEqual(h.sent, [said('查天氣')])
})

test('#6868 同一串字重送也算有動靜，60 秒重新起算', async () => {
  const h = make(); await h.call.start()
  h.emit({ t: 'partial', text: '嗯' })
  h.run(DICT_STALL_MS - 1000)
  h.emit({ t: 'partial', text: '嗯' })
  h.run(DICT_STALL_MS - 1000)
  assert.equal(h.count('stopListen'), 0)
  h.run(2000)
  assert.equal(h.count('stopListen'), 1)
})

test('#6868 上一通拉長的等待不帶進下一通', async () => {
  const h = make(); await h.call.start()
  h.talk(DICT_VOICE_STALL_MS + 200)
  h.run(1000)
  assert.equal(h.count('listen'), 2)
  await h.call.end()
  await h.call.start()
  assert.equal(h.count('listen'), 3)
  h.talk(DICT_VOICE_STALL_MS + 200)
  assert.equal(h.count('stopListen'), 2, '新的一通從原本的門檻算起')
})

test('#6868 零星幾聲不算有人在講', async () => {
  const h = make(); await h.call.start()
  for (let i = 0; i < DICT_VOICE_MIN - 1; i++) h.emit({ t: 'level', v: 1 })
  h.run(DICT_VOICE_STALL_MS * 2)
  assert.equal(h.count('stopListen'), 0)
})

test('#6868 有新的字就重新起算', async () => {
  const h = make(); await h.call.start()
  h.emit({ t: 'partial', text: '第一' })
  h.talk(DICT_VOICE_STALL_MS - 500)
  h.emit({ t: 'partial', text: '第一第二' })
  h.talk(DICT_VOICE_STALL_MS - 500)
  assert.equal(h.count('stopListen'), 0)
  h.emit({ t: 'partial', text: '第一第二' })
  h.talk(600)
  assert.equal(h.count('stopListen'), 1, '同一串字重送不算新字')
})

test('#6868 靜音時不計時，取消靜音後重新起算', async () => {
  const h = make(); await h.call.start()
  h.emit({ t: 'partial', text: '等一下' })
  h.call.toggleMute()
  assert.equal(h.count('stopListen'), 1)
  assert.equal(h.armed(), 0, '靜音就把計時收掉')
  h.talk(DICT_STALL_MS * 2)
  assert.equal(h.count('stopListen'), 1)
  assert.equal(h.count('listen'), 1)
  assert.deepEqual(h.sent, [])
  h.call.toggleMute()
  assert.equal(h.count('listen'), 2)
  h.talk(DICT_VOICE_STALL_MS - 100)
  assert.equal(h.count('stopListen'), 1)
})

test('#6868 對方說話（念出中）時不計時', async () => {
  const h = make(); await h.call.start()
  h.call.onLog([{ k: 'them', id: 'r1', text: '好的，我來查' }])
  assert.equal(h.count('speak'), 1)
  assert.equal(h.count('stopListen'), 1)
  assert.equal(h.armed(), 0, '念出時沒有計時')
  h.talk(DICT_VOICE_STALL_MS * 3)
  assert.equal(h.count('stopListen'), 1, '念出中沒有在聽，不重開')
  assert.equal(h.count('listen'), 1)
})

test('#6868 掛斷後不再重開', async () => {
  const h = make(); await h.call.start()
  h.emit({ t: 'partial', text: '再見' })
  await h.call.end()
  assert.equal(h.armed(), 0, '掛斷就把計時收掉')
  h.talk(DICT_STALL_MS * 2)
  assert.equal(h.count('listen'), 1)
  assert.equal(h.count('stopListen'), 0)
  assert.deepEqual(h.sent, [])
})

test('#6868 卡住送出的那句寄出後，下一次聽重新計時', async () => {
  const h = make(); await h.call.start()
  h.emit({ t: 'partial', text: '查天氣' })
  h.talk(DICT_VOICE_STALL_MS + 200)
  await h.settle()
  assert.deepEqual(h.sent, [said('查天氣')])
  h.call.onLog([{ k: 'them', id: 'r1', text: '晴天' }])
  h.emit({ t: 'tts-done', id: 'c1' })
  h.run(ECHO_GUARD_MS + 10)
  assert.equal(h.count('listen'), 2, '念完回到聽你說')
  h.emit({ t: 'partial', text: '那後天呢' })
  h.talk(DICT_VOICE_STALL_MS - 100)
  assert.equal(h.count('stopListen'), 1, '新的一次聽從零起算')
  h.talk(400)
  assert.equal(h.count('stopListen'), 2)
})
