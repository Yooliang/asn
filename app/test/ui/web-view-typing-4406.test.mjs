import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import * as c from '../../ui/lib/web/web-view-crypto.mjs'
import { createViewChannel, createWebRemoteViews, endText } from '../../ui/lib/web/web-view-session.mjs'
import { GAP_END_MS, INPUT_EVENT, RESEND_MS } from '../../ui/lib/web/web-view-input.mjs'
import { FRAME_EVENT } from '../../ui/lib/term/term-remote.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { FRAME, ended, haltRigs, openInput, rig, tick, until } from '../helpers/web-view-rig.mjs'

afterEach(haltRigs)

const zh = k => CATALOG[k]['zh-Hant']

async function typing(opts) {
  const r = await rig(opts)
  const { id } = await r.views.start('t-node', '小乙', '工作機', 'input')
  r.state.status = 'accepted'
  await until('開了頻道', () => r.state.onEvent !== null)
  const ik = await c.subKey(r.state.key, c.INPUT_KEY_LABEL)
  let seq = 0
  return {
    ...r,
    id,
    got: () => Promise.all(r.state.sent.map(([, p]) => openInput(ik, id, p.w))),
    say: async more => r.state.onEvent('frame', { w: await r.frame(++seq, { ...FRAME, ...more }) }),
  }
}

const settle = async () => { for (let i = 0; i < 20; i++) await tick() }

test('#4406 網頁打字：發起時講明是打字，那台接受後字才送得出去，那台解得開、照順序', async () => {
  const r = await rig()
  const got = await r.views.start('t-node', '小乙', '工作機', 'input')
  assert.equal(r.calls[0][1].scope, 'input')
  assert.equal(got.scope, 'input')
  await assert.rejects(r.views.send(got.id, 'ls', false), { message: zh('view_input.not_open') }, '那台還沒接受')
  assert.equal(r.state.sent.length, 0)
  const t = await typing()
  await Promise.all([t.views.send(t.id, 'ls', false), t.views.send(t.id, '貼上的字', true), t.views.send(t.id, '\r', false)])
  assert.deepEqual(t.state.sent.map(([e]) => e), [INPUT_EVENT, INPUT_EVENT, INPUT_EVENT])
  assert.deepEqual(await t.got(), [{ seq: 1, keys: { d: 'ls' } }, { seq: 2, keys: { d: '貼上的字', p: true } }, { seq: 3, keys: { d: '\r' } }])
})

test('#4406 那台確認收到的不補送；沒確認的一秒後補送同一段，之後再打的也照樣補送', async () => {
  const r = await typing()
  await r.views.send(r.id, 'a', false)
  await r.say({ ack: 1 })
  r.advance(RESEND_MS)
  await settle()
  assert.equal(r.state.sent.length, 1, '確認過的不再送')
  await r.views.send(r.id, 'b', false)
  await settle()
  assert.equal(r.state.sent.length, 2, '一秒內不補送')
  r.advance(RESEND_MS)
  await until('補送', () => r.state.sent.length === 3)
  assert.deepEqual(r.state.sent[2], r.state.sent[1], '補送的是同一段')
  await r.say({ ack: 2 })
  r.advance(RESEND_MS)
  await settle()
  assert.equal(r.state.sent.length, 3)
  assert.equal(ended(r).length, 0)
})

test('#4406 超過五秒都沒確認：停住、不再收字，結束時說最後幾個字可能沒送到，位子放掉', async () => {
  const r = await typing()
  await r.views.send(r.id, 'rm', false)
  r.advance(GAP_END_MS)
  await settle()
  assert.equal(ended(r).length, 0, '剛好五秒還不算')
  r.advance(1)
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, endText('input_stalled'))
  assert.match(ended(r)[0][1].text, /網路不穩.*最後幾個字可能沒送到/)
  await assert.rejects(r.views.send(r.id, 'x', false), { message: zh('view_input.not_open') })
  assert.equal(r.calls.at(-1)[1].state, 'ended', '跟後台說結束')
  assert.equal(r.state.closed, 1)
  assert.ok(r.logs.some(l => l.includes('scope=input reason=input_stalled')), r.logs.join('\n'))
  assert.ok(!r.logs.join('\n').includes('rm'), '記錄不寫打了什麼')
  await r.views.start('t-node', '小乙', '工作機', 'input')
})

test('#4406 頻道斷著時打的字不會掉：接回來就補送', async () => {
  const r = await typing()
  r.state.offline = true
  await r.views.send(r.id, 'a', false)
  r.state.offline = false
  r.advance(RESEND_MS)
  await until('補送', () => r.state.sent.length === 2)
  assert.deepEqual(r.state.sent[1], r.state.sent[0])
})

test('#4406 同時只能在一個畫面打字；看畫面不占這個位子，結束或發起失敗就放掉', async () => {
  const r = await rig()
  await r.views.start('t-node', '小甲', '工作機')
  const a = await r.views.start('t-node', '小乙', '工作機', 'input')
  await assert.rejects(r.views.start('t-node', '小丙', '工作機', 'input'), { message: zh('view_input.too_many') })
  assert.equal(r.views.open(), 2, '被擋的那次不占看畫面的名額')
  r.views.stop(a.id)
  await until('結束', () => ended(r).length === 1)
  await r.views.start('t-node', '小丙', '工作機', 'input')
  const bad = await rig({ signed: false })
  await assert.rejects(bad.views.start('t-node', '小乙', '工作機', 'input'), { message: zh('view_start.not_yours') })
  await assert.rejects(bad.views.start('t-node', '小乙', '工作機', 'input'), { message: zh('view_start.not_yours') }, '不是「先結束另一個」')
})

test('#4406 別的設備正在那台打字：講的是打字，不是三個畫面', async () => {
  const views = createWebRemoteViews({
    api: async () => { throw Object.assign(new Error('term_view_start HTTP 409 busy'), { status: 409, backendCode: 'busy' }) },
    signKey: async () => (await c.newDeviceKey()).privateKey,
    meNode: () => 'web-1',
    openChannel: () => assert.fail('不該開頻道'),
    emit: () => {},
    log: () => {},
  })
  await assert.rejects(views.start('t-node', '小乙', '工作機', 'input'), { message: zh('view_start.busy_typing') })
})

test('#4406 那台的簽章對不上：不開頻道、送不出字、位子放掉', async () => {
  const r = await rig({ badSig: true })
  const { id } = await r.views.start('t-node', '小乙', '工作機', 'input')
  r.state.status = 'accepted'
  await until('結束', () => ended(r).length === 1)
  assert.equal(r.state.onEvent, null)
  await assert.rejects(r.views.send(id, 'a', false), { message: zh('view_input.not_open') })
  r.state.status = 'requested'
  await r.views.start('t-node', '小乙', '工作機', 'input')
})

test('#4406 切到別的分頁時不送字，切回來照樣能打；看畫面的那次送不了字', async () => {
  const r = await typing()
  r.views.pause(r.id, true)
  await assert.rejects(r.views.send(r.id, 'a', false), { message: zh('view_input.not_shown') })
  r.views.pause(r.id, false)
  await r.views.send(r.id, 'b', false)
  assert.deepEqual(await r.got(), [{ seq: 1, keys: { d: 'b' } }])
  const v = await rig()
  const { id } = await v.views.start('t-node', '小乙', '工作機')
  v.state.status = 'accepted'
  await until('開了頻道', () => v.state.onEvent !== null)
  await assert.rejects(v.views.send(id, 'a', false), { message: zh('view_input.not_open') })
  assert.equal(v.state.sent.length, 0)
})

test('#4406 那台說有按鍵沒交出去：數字跟著畫面交給元件，確認的編號不外流', async () => {
  const r = await typing()
  await r.say({ ack: 0, keys_dropped: 2 })
  await until('畫面', () => r.events.some(([n]) => n === FRAME_EVENT))
  assert.deepEqual(r.events[0][1].meta, { cursor_x: 1, cursor_y: 2, cols: 80, rows: 24, keys_dropped: 2 })
})

test('#4406 那台因為太久沒打字先結束：講那台的原因', async () => {
  const r = await typing()
  r.state.status = 'ended'
  r.state.endReason = 'input_idle'
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, '太久沒有打字，這次已經結束')
})

test('#4406 頻道送字：進了頻道才送，格式跟電腦端一樣；沒進、斷了、關了都回沒送出', () => {
  const sockets = []
  const timers = []
  const ch = createViewChannel({
    base: 'https://x.supabase.co',
    anon: 'anon',
    topic: 'tv',
    onEvent: () => {},
    makeSocket: url => { const s = { url, sent: [], send(m) { this.sent.push(JSON.parse(m)) }, close() { this.closed = true } }; sockets.push(s); return s },
    setTimer: f => { timers.push(f); return timers.length },
    clearTimer: () => {},
    setBeat: () => 1,
    clearBeat: () => {},
    log: () => {},
  })
  const join = s => { s.onopen(); s.onmessage({ data: JSON.stringify({ topic: 'realtime:tv', event: 'phx_reply', payload: { status: 'ok' } }) }) }
  assert.equal(ch.send('input', { w: 'a' }), false, '還沒連上')
  sockets[0].onopen()
  assert.equal(ch.send('input', { w: 'a' }), false, '還沒進頻道')
  join(sockets[0])
  assert.equal(ch.send('input', { w: 'b' }), true)
  const { ref, ...sent } = sockets[0].sent.at(-1)
  assert.deepEqual(sent, { topic: 'realtime:tv', event: 'broadcast', payload: { type: 'broadcast', event: 'input', payload: { w: 'b' } }, join_ref: '1' })
  assert.match(ref, /^\d+$/)
  sockets[0].onclose()
  assert.equal(ch.send('input', { w: 'c' }), false, '斷了')
  timers[0]()
  join(sockets[1])
  sockets[1].send = () => { throw new Error('InvalidStateError') }
  assert.equal(ch.send('input', { w: 'd' }), false, '瀏覽器丟錯也只是沒送出')
  ch.close()
  assert.equal(ch.send('input', { w: 'e' }), false)
})

test('#4406 按了結束或登出：回報還沒跑完，當下就不再收字，正在加密的也不送，沒確認的不補送', async () => {
  for (const end of [r => r.views.stop(r.id), r => r.views.endAll('web_ended')]) {
    const r = await typing()
    await r.views.send(r.id, 'a', false)
    haltRigs()
    await settle()
    const sealing = r.views.send(r.id, 'b', false)
    end(r)
    await assert.rejects(sealing, { message: zh('view_input.not_open') })
    await assert.rejects(r.views.send(r.id, 'c', false), { message: zh('view_input.not_open') })
    assert.equal(ended(r).length, 0, '收尾還沒跑完，擋下來的是結束的記號')
    assert.equal(r.state.sent.length, 1)
  }
})

test('#4406 切走分頁的那一下那台剛好確認：照樣算收到，切回來不會誤判網路不穩', async () => {
  const r = await typing()
  await r.views.send(r.id, 'a', false)
  r.views.pause(r.id, true)
  await r.say({ ack: 1 })
  r.advance(GAP_END_MS + 1)
  await settle()
  r.views.pause(r.id, false)
  assert.equal(ended(r).length, 0)
  assert.equal(r.state.sent.length, 1)
})

test('#4406 剛結束一個畫面的打字，馬上去另一個畫面打：等前一個收完就開始，不叫人先結束', async () => {
  const r = await typing()
  r.views.stop(r.id)
  r.state.status = 'requested'
  await r.views.start('t-node', '小丙', '工作機', 'input')
  assert.equal(ended(r).length, 1)
  assert.deepEqual(r.calls.filter(([a, b]) => a === 'term_view_start' || b.state === 'ended').map(([a]) => a), ['term_view_start', 'term_view_report', 'term_view_start'], '先跟後台說前一個結束')
})

test('#4406 打字等那台接受不套看畫面的兩分鐘，跟電腦端一樣等到這次到期', async () => {
  const r = await rig({ wait: true })
  await r.views.start('t-node', '小乙', '工作機', 'input')
  await until('結束', () => ended(r).length === 1)
  assert.equal(ended(r)[0][1].text, endText('expired'))
})
