import test from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { settle } from '../helpers/saved-loc-pane.mjs'
import { RATE, build } from '../audio-helpers.mjs'
import { fid, startFakeRelay, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createPostText, createUnsent } from '../../ui/lib/chat/unsent.mjs'
import { createPhoneCallApi } from '../../ui/lib/mobile/phone-call.mjs'
import { createVoiceUi } from '../../ui/lib/voice/voice-ui.mjs'
import { CALL_MARKER } from '../../ui/lib/call/call-session.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const friend = { id: 'M1/p1', node: 'M1', agent: 'a', nick: '阿華', engine: 'claude', status: 'idle' }
const OFFLINE = '連線失敗：連不上 ASN，請檢查網路'
const LOST = '訊息沒有送到：連不上 ASN，請檢查網路。'
const quiet = async m => { for (let i = 0; i < 4; i++) { await settle(m); await new Promise(r => setTimeout(r, 0)) } }

async function chat({ phone = false, before = [] } = {}) {
  let onChunk = null, native = null, P = null, unsent = null
  const records = []
  const net = { down: true, sent: [], hold: null }, theirs = [], spoken = [], heard = ['幫我看一下今天的行程']
  const post = createPostText({ hub: null, getCore: () => ({
    logOf: () => [],
    send: async (id, text) => { net.sent.push(text); await net.hold; return net.down ? { ok: false, error: OFFLINE } : { ok: true } },
  }) })
  const show = () => { P.log = [...theirs, ...unsent.rows(friend.id, [])] }
  const m = mountComponent({
    setup() {
      const V = globalThis.Vue
      P = V.reactive({ log: [] })
      unsent = createUnsent({ post, changed: show })
      const pane = V.ref(null)
      P.pane = pane
      const call = {
        available: () => true, micState: () => 'granted', requestMic() {}, listen() {}, stopListen() {},
        speak: (id, text) => spoken.push(text), stopSpeak() {}, end() {}, onEvent: f => { native = f; return () => {} },
      }
      const way = phone
        ? { phone: true, viewActive: true, callApi: createPhoneCallApi({ shell: { call, keepAwake() {} }, send: unsent.send, reactive: V.reactive, log() {}, holdBack: () => () => {}, lang: () => 'zh' }) }
        : { voice: createVoiceUi({
          invoke: async (cmd, args) => {
            if (cmd === 'stt_status') return { ready: true }
            if (cmd === 'stt_transcribe') return heard.length > 1 ? heard.shift() : heard[0]
            if (cmd === 'tts_speak') { spoken.push(args.text); return { mime: 'audio/mpeg', audio: 'QUJD' } }
            return null
          },
          reactive: V.reactive,
          createMic: () => ({ rate: RATE, start: async o => { onChunk = o.onChunk }, stop: async () => ({ samples: new Float32Array(0), rate: RATE }) }),
          createAudio: () => ({ play: async () => {}, stop() {}, onended: null }),
        }) }
      return () => V.h(ChatPane, { ref: pane, friend, log: P.log, active: true, noBar: true, ...way, onSend: (t, o) => unsent.send(friend.id, t, o), onBarRecord: e => records.push(e.text), onUnsent: (n, key) => unsent.act(friend.id, n, key) })
    },
  })
  await quiet(m)
  for (const text of before) await unsent.send(friend.id, text, { voice: true })
  await quiet(m)
  P.pane.startCall()
  await quiet(m)
  const view = () => m.find('.callview', m.document.body)
  return {
    m, net, spoken, heard, records, rows: () => P.log.filter(e => e.k === 'unsent'),
    status: () => view().querySelector('.call-status').textContent,
    note: () => view().querySelector('.call-note')?.textContent ?? '',
    say: async () => {
      if (phone) native({ t: 'result', text: heard[0] })
      else {
        const take = build([0.6, 0.002, false], [1.5, 0.1, true], [1.5, 0.002, false])
        for (let i = 0; i < take.samples.length; i += 1600) onChunk(take.samples.slice(i, i + 1600))
      }
      await quiet(m)
    },
    reply: async text => { theirs.push({ k: 'them', id: `r${theirs.length}`, t: Date.now(), text }); show(); await quiet(m) },
    press: async label => { await m.trigger(m.findByText(label, 'button', m.find('.msg.unsent')), 'click'); await quiet(m) },
    hangUp: async () => { P.pane.hangUp(); await quiet(m) },
    type: async text => { await unsent.send(friend.id, text); await quiet(m) },
    act: async (n, key) => { await unsent.act(friend.id, n, key); await quiet(m) },
    done: async () => { P.pane?.hangUp(); await quiet(m); m.unmount() },
  }
}

for (const phone of [true, false]) {
  const where = phone ? '手機' : '電腦'
  const listening = phone ? '聽你說…' : '聆聽中…請說話'
  test(`#8485 ${where}通話中沒送出去：通話畫面馬上說沒有送到、繼續聽；掛斷後那句還在，按重送就送出去`, async () => {
    const c = await chat({ phone })
    try {
      await c.say()
      assert.equal(c.note(), LOST)
      assert.equal(c.status(), listening)
      await c.hangUp()
      assert.deepEqual(c.records, [])
      const row = c.m.find('.msg.unsent')
      assert.match(row.textContent, /幫我看一下今天的行程/)
      for (const label of ['重送', '修改', '刪除']) assert.ok(c.m.findByText(label, 'button', row), label)
      c.net.down = false
      await c.press('重送')
      assertNoEl(c.m.document.body, '.msg.unsent')
      assert.deepEqual(c.net.sent, Array(2).fill(`${CALL_MARKER}\n幫我看一下今天的行程`))
    } finally { await c.done() }
  })

  test(`#8485 ${where}通話中沒送出去的那句之後送到了：通話繼續，回信照念`, async () => {
    const c = await chat({ phone })
    try {
      await c.say()
      c.net.down = false
      await c.act(c.rows()[0].n, 'retry')
      assert.equal(c.rows().length, 0)
      await c.reply('今天沒有行程')
      assert.deepEqual(c.spoken, ['今天沒有行程'])
      assert.equal(c.note(), '')
    } finally { await c.done() }
  })
}

test('#8485 電腦通話中：還在送的不算沒送到；重送又失敗不再說一次；同一句再說一次又沒送到照樣說', async () => {
  const c = await chat()
  try {
    let go
    c.net.hold = new Promise(r => { go = r })
    await c.say()
    assert.equal(c.status(), '對方思考中…')
    assert.equal(c.note(), '')
    go()
    await quiet(c.m)
    assert.equal(c.note(), LOST)
    await c.reply('我在')
    assert.equal(c.note(), '')
    await c.act(c.rows()[0].n, 'retry')
    assert.equal(c.note(), '')
  } finally { await c.done() }
})

test('#8485 電腦通話中：同一句話說兩次都沒送到，兩次都說，不會卡在等回信', async () => {
  const c = await chat()
  try {
    c.heard.splice(0, 1, '好', '好')
    await c.say()
    assert.equal(c.status(), '聆聽中…請說話')
    await c.say()
    assert.equal(c.rows().length, 2)
    assert.equal(c.status(), '聆聽中…請說話')
    assert.equal(c.note(), LOST)
  } finally { await c.done() }
})

test('#8485 電腦通話中：上一通留下的同一句、不是在通話中說的那則，都不算這通沒送到', async () => {
  const c = await chat({ before: [`${CALL_MARKER}\n幫我看一下今天的行程`] })
  try {
    assert.equal(c.rows().length, 1)
    await c.type('打字的')
    assert.equal(c.rows().length, 2)
    assert.equal(c.note(), '')
    c.net.down = false
    await c.say()
    assert.equal(c.note(), '')
    assert.equal(c.status(), '對方思考中…')
  } finally { await c.done() }
})

test('#8485 手機通話中斷線：真的核心送不出去，那句留在對話裡、帶著語音標記，不多一行沒有內容的說明', async () => {
  const relay = await startFakeRelay({ node: 'T', members: [{ id: 'W', agents: [{ name: 'W-阿華', status: 'idle', cwd_label: 'p' }] }].map(withCodes) })
  const transport = httpTransport(relay.url, 'T-ASN')
  const post = transport.send, voices = []
  let down = true, handler = null
  transport.send = async p => { voices.push(p.voice); if (down) throw new Error(OFFLINE); return post(p) }
  const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', isChatVisible: async () => true, pollMs: 60_000, rosterMs: 60_000 })
  await core.start()
  const id = fid('W', 'W-阿華')
  const unsent = createUnsent({ post: createPostText({ hub: null, getCore: () => core }) })
  const shell = { keepAwake() {}, call: { available: () => true, micState: () => 'granted', requestMic() {}, listen() {}, stopListen() {}, speak() {}, stopSpeak() {}, end() {}, onEvent: f => { handler = f; return () => {} } } }
  const call = createPhoneCallApi({ shell, send: unsent.send, log() {}, holdBack: null, lang: () => 'zh' }).newCall({ hints: () => [], friendId: () => id })
  try {
    await call.start([])
    handler({ t: 'result', text: '明天下午三點幫我改約' })
    for (let i = 0; i < 200 && !call.state.note; i++) await new Promise(r => setTimeout(r, 5))
    assert.equal(call.state.note, LOST)
    await call.end()
    assert.deepEqual(core.logOf(id).filter(m => m.k !== 'them'), [])
    const [row] = unsent.rows(id, core.logOf(id))
    assert.equal(row.text, `${CALL_MARKER}\n明天下午三點幫我改約`)
    down = false
    await unsent.act(id, row.n, 'retry')
    assert.equal(unsent.rows(id, core.logOf(id)).length, 0)
    assert.equal(core.logOf(id).at(-1).voice, true)
    assert.deepEqual(voices, [true, true])
  } finally { await call.end(); await core.stop(); await relay.close() }
})
