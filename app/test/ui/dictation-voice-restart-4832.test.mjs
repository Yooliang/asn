import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMobileDictation, DICT_STALL_MS, DICT_VOICE_STALL_MS, DICT_VOICE_STALL_MAX_MS, DICT_VOICE_LEVEL, DICT_VOICE_MIN } from '../../ui/lib/mobile/mobile-dictation.mjs'

function make() {
  let handler = null
  const calls = []
  const native = {
    available: () => true, micState: () => 'granted', requestMic() {},
    listen() { calls.push('listen') }, stopListen() { calls.push('stopListen') }, end() {},
    onEvent(fn) { handler = fn; return () => { handler = null } },
  }
  const timers = new Map(); let now = 0, seq = 0
  const texts = []
  const d = createMobileDictation({
    native, onText: t => texts.push(t),
    setTimer: (f, ms) => { const id = ++seq; timers.set(id, { f, at: now + ms }); return id }, clearTimer: id => timers.delete(id),
  })
  const run = ms => {
    const end = now + ms
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      timers.delete(next[0]); now = next[1].at; next[1].f()
    }
    now = end
  }
  const emit = e => handler?.(e)
  const talk = (ms, v = 0.8) => { for (let t = 0; t < ms; t += 100) { emit({ t: 'level', v }); run(100) } }
  const count = c => calls.filter(x => x === c).length
  return { d, texts, emit, run, talk, count, at: () => now }
}

test('#4832 有聲音但幾秒沒出字：保留畫面上的字、重新開一次辨識', async () => {
  const h = make(); await h.d.start()
  h.emit({ t: 'partial', text: '第一件事是下午去公園' })
  h.talk(DICT_VOICE_STALL_MS - 100)
  assert.equal(h.count('stopListen'), 0)
  h.talk(600)
  assert.equal(h.count('stopListen'), 1)
  assert.equal(h.count('listen'), 2)
  assert.equal(h.d.state.done, '第一件事是下午去公園')
  assert.equal(h.texts.at(-1), '第一件事是下午去公園')
})

test('#4832 安靜時不提早重開，仍由 60 秒那道處理', async () => {
  const h = make(); await h.d.start()
  h.talk(DICT_STALL_MS - 100, DICT_VOICE_LEVEL - 0.1)
  assert.equal(h.count('stopListen'), 0)
  h.talk(600, 0)
  assert.equal(h.count('stopListen'), 1)
})

test('#4832 零星幾聲雜音不算有人在講', async () => {
  const h = make(); await h.d.start()
  for (let i = 0; i < DICT_VOICE_MIN - 1; i++) h.emit({ t: 'level', v: 1 })
  h.run(DICT_VOICE_STALL_MS * 2)
  assert.equal(h.count('stopListen'), 0)
})

test('#4832 一直有雜音又沒出字：間隔拉長到上限，有新字才回到起點', async () => {
  const h = make(); await h.d.start()
  const marks = []
  let seen = 0
  for (let i = 0; i < 700; i++) {
    h.talk(100)
    if (h.count('stopListen') > seen) { seen = h.count('stopListen'); marks.push(h.at()) }
  }
  const gaps = marks.slice(1).map((m, i) => m - marks[i])
  assert.deepEqual([marks[0], ...gaps.slice(0, 2)], [DICT_VOICE_STALL_MS, DICT_VOICE_STALL_MS * 2, DICT_VOICE_STALL_MAX_MS])
  assert.ok(gaps.every(g => g <= DICT_VOICE_STALL_MAX_MS))
  h.emit({ t: 'partial', text: '聽到了' })
  const before = h.count('stopListen')
  h.talk(DICT_VOICE_STALL_MS + 100)
  assert.equal(h.count('stopListen'), before + 1)
})

test('#4832 部分結果重複送同一串不算新字', async () => {
  const h = make(); await h.d.start()
  for (let i = 0; i < 8; i++) { h.emit({ t: 'partial', text: '卡在這裡' }); h.talk(1000) }
  assert.equal(h.count('stopListen'), 1)
})

test('#4832 重開後又收到同一段：不重複、不不見；接著的新字照接', async () => {
  for (const late of ['partial', 'segment', 'result']) {
    const h = make(); await h.d.start()
    h.emit({ t: 'partial', text: '下午要去超市買菜' })
    h.talk(DICT_VOICE_STALL_MS + 500)
    assert.equal(h.count('listen'), 2)
    h.emit({ t: late, text: '下午要去超市買菜。' })
    assert.equal(h.texts.at(-1), '下午要去超市買菜', late)
    h.run(500)
    h.emit({ t: 'segment', text: '然後回家' })
    assert.equal(h.texts.at(-1), '下午要去超市買菜，然後回家', late)
  }
})

test('#4832 重開時畫面標重新接上中，過一下收掉；停止時清掉', async () => {
  const h = make(); await h.d.start()
  assert.equal(h.d.state.reconnecting, false)
  h.talk(DICT_VOICE_STALL_MS + 100)
  assert.equal(h.d.state.reconnecting, true)
  h.run(2000)
  assert.equal(h.d.state.reconnecting, false)
  h.talk(DICT_VOICE_STALL_MS * 2)
  h.d.stop()
  assert.equal(h.d.state.reconnecting, false)
  h.run(DICT_STALL_MS * 2)
  assert.equal(h.count('listen'), 3)
})
