import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ADD_TEXT, CLIP_CLEAR_MS, createAddDevice } from '../../ui/lib/account/add-device.mjs'

const CODE = 'ABCD2345'
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); if (m) await m.nextTick() } }
const signedIn = async () => ({ signed_in: true })

function fakeApi(over = {}) {
  const calls = []
  const rec = (label, result) => async (...a) => { calls.push([label, ...a]); return typeof result === 'function' ? result(...a) : result }
  const api = {
    peek: rec('peek', { kind: 'cloud', name: '夥伴甲', requested_ms: Date.now() }),
    approve: rec('approve', { id: 'C1', name: '夥伴甲' }),
    claim: rec('claim', { id: 'C2', name: '夥伴甲' }),
    create: rec('create', { id: 'C3', name: '雲端代理', key: 'SECRET-KEY-VALUE' }),
    list: rec('list', { nodes: [] }),
    revoke: rec('revoke', {}),
    ...over,
  }
  return { api, calls, names: () => calls.map(c => c[0]) }
}
const flowOf = (over, opts = {}) => {
  const f = fakeApi(over)
  return { ...f, flow: createAddDevice({ api: f.api, reactive: o => o, status: signedIn, copy: async () => {}, read: async () => CODE, ...opts }) }
}

test('#4341 複製密碼後 60 秒清剪貼簿；按完成或離開也清', async () => {
  const written = [], timers = []
  const timer = { set: (fn, ms) => { timers.push({ fn, ms }); return timers.length - 1 }, clear: id => { if (timers[id]) timers[id].cleared = true } }
  const a = flowOf(undefined, { copy: async t => { written.push(t) }, timer })
  a.flow.start('agent'); a.flow.setWay('password')
  await a.flow.makePassword(); await a.flow.copyPassword()
  assert.deepEqual(written, ['SECRET-KEY-VALUE'])
  assert.equal(timers.at(-1).ms, CLIP_CLEAR_MS)
  assert.equal(CLIP_CLEAR_MS, 60_000)
  assert.match(ADD_TEXT.clipNote, /嘗試/)
  timers.at(-1).fn(); await settle()
  assert.deepEqual(written, ['SECRET-KEY-VALUE', ''])
  assert.equal(a.flow.state.clipNote, ADD_TEXT.clipCleared)

  const b = flowOf(undefined, { copy: async t => { written.push(t) }, timer })
  b.flow.start('agent'); await b.flow.makePassword(); await b.flow.copyPassword()
  await b.flow.close()
  assert.equal(written.at(-1), '', '按完成就清')
  assert.equal(b.flow.state.secret, null)

  const c = flowOf(undefined, { copy: async t => { written.push(t) }, timer })
  c.flow.start('agent'); await c.flow.makePassword(); await c.flow.copyPassword()
  await c.flow.leave()
  assert.equal(written.at(-1), '', '離開就清')
  assert.equal(c.flow.state.listMsg, ADD_TEXT.droppedSecret)
})

test('#4825 預設 timer 不能把瀏覽器的 setTimeout 當物件方法叫（Illegal invocation）', async () => {
  const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout
  const scheduled = [], cleared = []
  const guard = fnKind => function (...a) {
    if (this !== undefined && this !== globalThis) throw new Error(`Illegal invocation: ${fnKind}`)
    return fnKind === 'setTimeout' ? (scheduled.push(a), scheduled.length) : cleared.push(a[0])
  }
  globalThis.setTimeout = guard('setTimeout')
  globalThis.clearTimeout = guard('clearTimeout')
  try {
    const written = []
    const a = flowOf(undefined, { copy: async t => { written.push(t) } })
    a.flow.start('agent'); await a.flow.makePassword(); await a.flow.copyPassword()
    assert.deepEqual(written, ['SECRET-KEY-VALUE'])
    assert.equal(scheduled.length, 1)
    assert.equal(scheduled[0][1], CLIP_CLEAR_MS)
    await a.flow.copyPassword()
    assert.deepEqual(cleared, [1], '再複製一次要先取消前一個計時')
    assert.equal(scheduled.length, 2)
  } finally { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear }
})

test('#4341 清剪貼簿失敗不能沒聲音：畫面提醒用別的內容蓋掉，回到前景再試；離開時清單頁也講', async () => {
  let fail = true, now = 1_000_000
  const written = []
  const a = flowOf(undefined, {
    copy: async t => { if (t === '' && fail) throw new Error('denied'); written.push(t) },
    now: () => now, timer: { set: () => 1, clear: () => {} },
  })
  const info = console.info; console.info = () => {}
  try {
    a.flow.start('agent'); await a.flow.makePassword(); await a.flow.copyPassword()
    now += CLIP_CLEAR_MS + 1
    assert.equal(await a.flow.clearClipboard(), false)
    assert.equal(a.flow.state.clipNote, ADD_TEXT.clipFail)
    assert.match(ADD_TEXT.clipFail, /密碼可能還在裡面/)
    fail = false
    a.flow.onVisible(); await settle()
    assert.deepEqual(written.filter(t => t === ''), [''])
    assert.equal(a.flow.state.clipNote, ADD_TEXT.clipCleared)

    fail = true
    const b = flowOf(undefined, { copy: async t => { if (t === '' && fail) throw new Error('denied'); written.push(t) }, timer: { set: () => 1, clear: () => {} } })
    b.flow.start('agent'); await b.flow.makePassword(); await b.flow.copyPassword()
    await b.flow.leave()
    assert.equal(b.flow.state.listMsg, ADD_TEXT.droppedSecret + ADD_TEXT.clipFail)
  } finally { console.info = info }
})
