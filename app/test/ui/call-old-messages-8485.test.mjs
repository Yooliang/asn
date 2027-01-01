import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { settle } from '../helpers/saved-loc-pane.mjs'
import { createPhoneCallApi } from '../../ui/lib/mobile/phone-call.mjs'
import { mergeHistory } from '../../ui/lib/chat/history.mjs'
import { createTakeFresh } from '../../ui/lib/call/call-fresh.mjs'
import { createCallSession } from '../../ui/lib/call/call-session.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const MIN = 60_000, DAY = 86_400_000
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const row = (n, t, body) => ({ id: uuid(n), dir: 'them', body, created_at: new Date(t).toISOString() })

async function phone(log) {
  const spoken = []
  let handler = null, P = null
  const call = {
    available: () => true, micState: () => 'granted', requestMic() {}, listen() {}, stopListen() {},
    speak: (id, text) => spoken.push({ id, text }), stopSpeak() {}, end() {}, onEvent: f => { handler = f; return () => { handler = null } },
  }
  const m = mountComponent(ChatPane, V => (P = V.reactive({
    friend: { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿華', engine: 'claude', status: 'idle' },
    log, noBar: true, phone: true, active: false, viewActive: true,
    callApi: createPhoneCallApi({ shell: { call, keepAwake() {} }, reactive: V.reactive, log: () => {}, holdBack: () => () => {}, send: async () => ({ ok: true }), lang: () => 'zh' }),
  })))
  await settle(m)
  await m.trigger(m.find('[aria-label="通話"]'), 'click')
  await settle(m)
  handler({ t: 'result', text: '今天天氣如何' })
  await settle(m)
  return {
    m, spoken: () => spoken.map(s => s.text),
    inCall: () => !!m.find('.callview', m.document.body),
    load: async rows => { P.log = mergeHistory(P.log, rows, '阿華').log; await settle(m) },
    finish: async () => { for (const s of spoken) handler?.({ t: 'tts-done', id: s.id }); await settle(m) },
  }
}

for (const [name, log, ago] of [
  ['往上補進更早的', [{ k: 'them', id: uuid(9), t: Date.now() - 1000, text: '剛才那件事處理好了' }], [3 * DAY, 2 * DAY]],
  ['手機上最新一則是五天前，補進這幾天沒收到的', [{ k: 'them', id: uuid(9), t: Date.now() - 5 * DAY, text: '五天前的' }], [3 * DAY, 2 * DAY]],
  ['手機上還沒有這個對話，整份第一次讀進來', [], [3 * DAY, 2 * DAY]],
]) {
  test(`#8485 手機：打開對話馬上按通話，${name}：不念、不自己掛斷，之後的回信照念`, async () => {
    const p = await phone(log)
    try {
      await p.load([row(1, Date.now() - ago[0], '報價單已經寄出'), row(2, Date.now() - ago[1], '前天那通先聊到這，再見\n〔結束通話〕')])
      assert.deepEqual(p.spoken(), [])
      assert.equal(p.inCall(), true)
      await p.load([row(3, Date.now(), '今天是晴天')])
      assert.deepEqual(p.spoken(), ['今天是晴天'])
      await p.finish()
      assert.equal(p.inCall(), true)
      await p.load([row(4, Date.now(), '那先這樣\n〔結束通話〕')])
      await p.finish()
      assert.equal(p.inCall(), false)
    } finally { p.m.unmount() }
  })
}

test('#8485 電腦：這幾天沒收到的訊息在通話中才補進來，也不念、不掛斷', async () => {
  const spoken = [], start = Date.now()
  const call = createCallSession({
    mic: { rate: 16000, start: async () => {}, stop: async () => {} }, transcribe: async () => '', sttStatus: async () => ({ ready: true }),
    player: { phase: 'idle', error: '', enqueue: (key, text) => spoken.push(text), stop() {} }, onTts: () => () => {}, send() {}, setTick: () => 0, clearTick() {},
  })
  const old = { k: 'them', id: 'a', t: start - 5 * DAY, text: '五天前的' }
  try {
    assert.equal(await call.start([old]), true)
    const missed = [old, { k: 'them', id: 'b', t: start - 2 * DAY, text: '前天的' }]
    call.onLog(missed)
    assert.deepEqual(spoken, [])
    call.onLog([...missed, { k: 'them', id: 'c', t: Date.now(), text: '剛回的' }])
    assert.deepEqual(spoken, ['剛回的'])
  } finally { await call.end() }
})

test('#8485 這台時鐘比後台快幾分鐘，回信照樣算新的；同一則只算一次；沒寫時間的照編號認', () => {
  const start = 1_000 * MIN
  const take = createTakeFresh([{ k: 'them', id: 'a', t: start - 60 * MIN, text: '舊的' }, { k: 'them', id: 'b', text: '沒寫時間的舊話' }], start)
  assert.equal(take({ k: 'them', id: 'c', t: start - 8 * MIN, text: '回信' }), true)
  assert.equal(take({ k: 'them', id: 'c', t: start - 8 * MIN, text: '回信' }), false)
  assert.equal(take({ k: 'them', id: 'd', t: start - 11 * MIN, text: '通話前的' }), false)
  assert.equal(take({ k: 'them', id: 'b', text: '沒寫時間的舊話' }), false)
  assert.equal(take({ k: 'them', id: 'e', text: '沒寫時間的回信' }), true)
})
