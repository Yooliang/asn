import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMobileDictation, finalText } from '../../ui/lib/mobile/mobile-dictation.mjs'
import { createMobileCall } from '../../ui/lib/mobile/mobile-call.mjs'
import { CALL_MARKER } from '../../ui/lib/call/call-session.mjs'

function shell() {
  let handler = null
  const calls = []
  return {
    calls,
    native: {
      available: () => true, micState: () => 'granted', requestMic() {},
      listen() { calls.push('listen') }, stopListen() { calls.push('stopListen') },
      speak() {}, stopSpeak() {}, end() {},
      onEvent(fn) { handler = fn; return () => { handler = null } },
    },
    emit: e => handler?.(e),
  }
}
function timers() {
  const due = new Map()
  let seq = 0
  return {
    setTimer: (f, ms) => { due.set(++seq, { f, ms }); return seq },
    clearTimer: id => due.delete(id),
    relisten: () => { for (const [id, t] of [...due]) if (t.ms < 2000) { due.delete(id); t.f() } },
  }
}

async function dictation() {
  const s = shell(), texts = [], tm = timers()
  const d = createMobileDictation({ native: s.native, onText: t => texts.push(t), setTimer: tm.setTimer, clearTimer: tm.clearTimer })
  await d.start()
  return { ...s, d, texts, relisten: tm.relisten }
}

test('#8977 語音輸入：最後結果只剩中途結果的後半段時，畫面上已出現的字不會不見', async () => {
  const h = await dictation()
  h.emit({ t: 'partial', text: '今天下午三點要跟客戶開會' })
  assert.equal(h.texts.at(-1), '今天下午三點要跟客戶開會')
  h.emit({ t: 'segment', text: '跟客戶開會' })
  assert.equal(h.d.state.done, '今天下午三點要跟客戶開會')
  assert.equal(h.texts.at(-1), '今天下午三點要跟客戶開會')
})

test('#8977 語音輸入：一句一句的結果也一樣；接著講的下一句照常接上，不重複', async () => {
  const h = await dictation()
  h.emit({ t: 'partial', text: '明天早上去銀行' })
  h.emit({ t: 'result', text: '去銀行。' })
  assert.equal(h.d.state.done, '明天早上去銀行')
  h.relisten()
  assert.equal(h.calls.filter(c => c === 'listen').length, 2)
  h.emit({ t: 'partial', text: '順便繳水電費' })
  h.emit({ t: 'segment', text: '順便繳水電費' })
  assert.equal(h.texts.at(-1), '明天早上去銀行，順便繳水電費')
  assert.equal(h.texts.at(-1).match(/銀行/g).length, 1)
})

test('#8977 語音輸入：最後結果改了字、比較長或跟中途不同，照用最後結果', async () => {
  const h = await dictation()
  h.emit({ t: 'partial', text: '我想訂兩張票' })
  h.emit({ t: 'segment', text: '我想訂兩張火車票' })
  assert.equal(h.d.state.done, '我想訂兩張火車票')
  h.emit({ t: 'partial', text: '後天回來' })
  h.emit({ t: 'segment', text: '後天回萊' })
  assert.equal(h.texts.at(-1), '我想訂兩張火車票，後天回萊')
})

test('#8977 判斷：去掉空白與標點後比，包含在中途結果裡又比較短才留中途；空的最後結果也留中途', () => {
  assert.equal(finalText('客戶開會', '今天要跟客戶開會'), '今天要跟客戶開會')
  assert.equal(finalText('客戶，開會。', '今天要跟客戶開會'), '今天要跟客戶開會')
  assert.equal(finalText('', '今天要跟客戶開會'), '今天要跟客戶開會')
  assert.equal(finalText('今天要跟客戶開會。', '今天要跟客戶開會'), '今天要跟客戶開會。')
  assert.equal(finalText('今天要跟客人開會', '今天要跟客戶開會'), '今天要跟客人開會')
  assert.equal(finalText('會議改到週五', ''), '會議改到週五')
  assert.equal(finalText('今天跟客人開會', '今天要跟客戶開會'), '今天跟客人開會')
})

test('#8977 通話：最後結果只剩後半段時，寄出的是已經聽到的整句，只寄一次', async () => {
  const s = shell(), sent = [], tm = timers()
  const call = createMobileCall({
    native: s.native, send: async text => { sent.push(text) }, log: () => {},
    setTimer: tm.setTimer, clearTimer: tm.clearTimer, setTick: () => 0, clearTick: () => {}, now: () => 0,
  })
  await call.start()
  s.emit({ t: 'partial', text: '幫我查一下明天的會議' })
  s.emit({ t: 'result', text: '明天的會議' })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(sent, [`${CALL_MARKER}\n幫我查一下明天的會議`])
})

test('#8977 語音輸入：中途結果帶著前一段已定稿的字時，最後結果只有新的一段，不會貼兩次', async () => {
  const h = await dictation()
  h.emit({ t: 'segment', text: '今天下午開會' })
  h.emit({ t: 'partial', text: '今天下午開會記得帶筆電' })
  h.emit({ t: 'segment', text: '記得帶筆電' })
  assert.equal(h.texts.at(-1), '今天下午開會，記得帶筆電')
})
