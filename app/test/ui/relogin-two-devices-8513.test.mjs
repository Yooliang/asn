import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AGAIN_PURPOSE, DRAWER_TEXT, HEALTHY_TEXT, LOGIN_PROGRAM, TIMED_OUT_TEXT, createReloginDrawer } from '../../ui/lib/account/relogin-drawer.mjs'
import { CANCELLED_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { SID, mark, ready, rig as deviceRig, row } from '../helpers/relogin-rig.mjs'

const LINK = 'https://claude.ai/oauth/authorize?abc'
const NAMES = { H: '家用', W: '工作機' }
const ask = (id, node, extra = {}) => ({ id, node_name: NAMES[node], program: LOGIN_PROGRAM, purpose: 'p', fingerprint: 'c156-67ee', link: LINK, seconds_left: 500, ...extra })

const GONE = ['secret_reply HTTP 409 already_answered', /ok_or\("(這筆密碼請求已經結束[^"]*)"\)/.exec(fs.readFileSync(new URL('../../src-tauri/src/secret_remote/confirm.rs', import.meta.url), 'utf8'))[1]]

function rig(gone = GONE[0]) {
  const w = { pending: [], nodes: {}, answered: new Set(), replies: [], requests: [], notes: [], done: [], now: 1e6, reply: null }
  const api = {
    remoteRequest: async node => { w.requests.push(node); w.nodes[node] = { state: 'taken', detail: '' }; w.pending.push(ask(`req-${node}`, node)); return { already: false } },
    remoteStatus: async () => ({ nodes: Object.entries(w.nodes).map(([id, setup]) => ({ id, setup })) }),
    secretPending: async () => ({ requests: w.pending }),
    secretReply: async (id, value) => {
      w.replies.push([id, value])
      if (w.answered.has(id)) throw new Error(gone)
      const how = w.reply; w.reply = null
      if (typeof how === 'function') return how()
      if (how !== 'refused') { w.answered.add(id); w.pending = w.pending.filter(p => p.id !== id) }
      if (how) throw new Error('error sending request for url: connection reset')
    },
  }
  const flow = createReloginDrawer({ setupApi: api, askApi: api, openPage: async () => '', readClipboard: async () => '', notify: (text, kind) => w.notes.push([kind, text]), onAuthorized: p => w.done.push(p.node), now: () => w.now, setIntervalFn: () => { w.timers = (w.timers ?? 0) + 1; return w.timers }, clearIntervalFn: () => { w.timers-- } })
  return { w, flow, s: flow.state }
}
async function toSigning(r, node) {
  await r.flow.open(node, NAMES[node], 'a@x.test'); await r.flow.poll(); await r.flow.press('next')
  r.s.code = `AUTH-${node}`
  await r.flow.press('next')
}
async function parkedThenNext() {
  const r = rig()
  await toSigning(r, 'H')
  await r.flow.press('cancel')
  await r.flow.open('W', '工作機', 'a@x.test'); await r.flow.poll()
  assert.deepEqual([r.s.node, r.s.step], ['W', 'open'])
  return r
}
const finish = async (r, node, state, detail) => { r.w.nodes[node] = { state, detail }; await r.flow.poll(); await r.flow.poll() }

test('#8513 第一台「先關掉」後接著替第二台授權：第一台的結果照樣提示一次，第二台不受影響', async () => {
  const ok = await parkedThenNext()
  await finish(ok, 'H', 'done', 'ok')
  assert.deepEqual([ok.w.notes, ok.w.done], [[['ok', DRAWER_TEXT.noteOk('家用')]], ['H']])
  assert.deepEqual([ok.s.node, ok.s.step, ok.s.active], ['W', 'open', true])
  const healthy = await parkedThenNext()
  await finish(healthy, 'H', 'done', HEALTHY_TEXT)
  assert.deepEqual(healthy.w.notes, [['ok', DRAWER_TEXT.noteHealthy('家用')]])
  const bad = await parkedThenNext()
  await finish(bad, 'H', 'failed', '授權碼不對')
  assert.deepEqual([bad.w.notes, bad.w.done], [[['fail', DRAWER_TEXT.noteFail('家用', '授權碼不對')]], []])
  await bad.flow.press('next'); bad.s.code = 'AUTH-W'; await bad.flow.press('next')
  await finish(bad, 'W', 'done', 'ok')
  assert.equal(bad.s.step, 'ok')
  assert.deepEqual(bad.w.done, ['W'])
})

test('#8513 第二台做完、關掉抽屜之後，第一台還在等就繼續查；都有結果才停', async () => {
  const r = await parkedThenNext()
  await r.flow.press('next'); r.s.code = 'AUTH-W'; await r.flow.press('next')
  await finish(r, 'W', 'done', 'ok')
  await r.flow.press('next')
  assert.equal(r.s.active, false)
  assert.ok(r.w.timers > 0, '還有一台沒結果，不能停')
  await finish(r, 'H', 'done', 'ok')
  assert.deepEqual(r.w.notes, [['ok', DRAWER_TEXT.noteOk('家用')]])
  assert.equal(r.w.timers, 0)
})

test('#8513 第一台在背景時電腦說授權碼不對、沒貼完整：提示本人，回去那台接著貼，不重送要求', async () => {
  for (const [purpose, note] of [['p', DRAWER_TEXT.noteWrongCode('家用')], [AGAIN_PURPOSE, DRAWER_TEXT.notePartCode('家用')]]) {
    const r = await parkedThenNext()
    const again = ask('req-H2', 'H', { purpose })
    r.w.pending.push(again)
    await r.flow.poll(); await r.flow.poll()
    assert.deepEqual(r.w.notes, [['fail', note]])
    assert.equal(r.flow.claims({ program: LOGIN_PROGRAM, nodeName: '家用' }), true, '一般的密碼框不要再問一次')
    await r.flow.press('next'); r.s.code = 'AUTH-W'; await r.flow.press('next'); await r.flow.press('cancel')
    await r.flow.open('H', '家用', 'a@x.test')
    assert.deepEqual([r.s.node, r.s.step, r.s.active, r.s.req.id], ['H', 'open', true, 'req-H2'])
    assert.deepEqual(r.w.requests, ['H', 'W'])
    await finish(r, 'W', 'done', 'ok')
    assert.deepEqual(r.w.notes.at(-1), ['ok', DRAWER_TEXT.noteOk('工作機')])
  }
})

test('#8513 第一台在背景時按回那台：接著顯示授權中，結果出來直接看到', async () => {
  const r = await parkedThenNext()
  await r.flow.press('next'); r.s.code = 'AUTH-W'; await r.flow.press('next'); await r.flow.press('cancel')
  await r.flow.open('H', '家用', 'a@x.test')
  assert.deepEqual([r.s.step, r.s.active], ['signing', true])
  await finish(r, 'H', 'done', 'ok')
  assert.equal(r.s.step, 'ok')
  assert.deepEqual([r.w.notes, r.w.done], [[], ['H']])
})

test('#8513 第一台在背景時那台自己取消、或說過不對之後逾時：不再多提示', async () => {
  const cancelled = await parkedThenNext()
  await finish(cancelled, 'H', 'failed', CANCELLED_TEXT)
  assert.deepEqual([cancelled.w.notes, cancelled.w.done], [[], []])
  const late = await parkedThenNext()
  late.w.pending.push(ask('req-H2', 'H')); await late.flow.poll()
  await finish(late, 'H', 'failed', TIMED_OUT_TEXT)
  assert.deepEqual(late.w.notes, [['fail', DRAWER_TEXT.noteWrongCode('家用')]])
})

test('#8513 送授權碼還沒回應就先關掉、去弄第二台：真的沒送出去要提示；回到那台重新來', async () => {
  const r = rig()
  let drop
  await r.flow.open('H', '家用', 'a@x.test'); await r.flow.poll(); await r.flow.press('next')
  r.s.code = 'AUTH-H'
  r.w.reply = () => new Promise((_, no) => { drop = () => no(new Error('secret_reply HTTP 500')) })
  const sending = r.flow.press('next')
  await r.flow.press('cancel')
  await r.flow.open('W', '工作機', 'a@x.test')
  drop(); await sending
  assert.equal(r.w.notes.length, 1)
  assert.match(r.w.notes[0][1], /^家用 沒授權成功/)
  assert.equal(r.s.node, 'W')
  await r.flow.open('H', '家用', 'a@x.test')
  assert.deepEqual(r.w.requests, ['H', 'W', 'H'])
})

for (const gone of GONE) test(`#8513 送授權碼時回應斷掉、按上一步再送：回去等結果，授權好了就說好了（${gone}）`, async () => {
  const r = rig(gone)
  r.w.reply = 'lost'
  await toSigning(r, 'H')
  assert.deepEqual([r.s.step, r.s.canBack], ['fail', true])
  await r.flow.press('back'); r.s.code = 'AUTH-H'; await r.flow.press('next')
  assert.equal(r.s.step, 'signing')
  await finish(r, 'H', 'done', 'ok')
  assert.equal(r.s.step, 'ok')
  assert.deepEqual(r.w.done, ['H'])
})

for (const gone of GONE) test(`#8513 送授權碼時回應斷掉、按重來：那筆其實收下了就回去等，不重送要求（${gone}）`, async () => {
  const r = rig(gone)
  r.w.reply = 'lost'
  await toSigning(r, 'H')
  await r.flow.press('next')
  assert.equal(r.s.step, 'signing')
  assert.deepEqual(r.w.requests, ['H'])
  await finish(r, 'H', 'done', 'ok')
  assert.equal(r.s.step, 'ok')
  const real = rig()
  real.w.reply = 'refused'
  await toSigning(real, 'H')
  await real.flow.press('next')
  assert.deepEqual(real.w.requests, ['H', 'H'], '真的沒收下才重新要一張')
})

test('#8513 第一次送就說別處回覆過了：照舊當成結束，不能回上一步', async () => {
  const r = rig()
  await r.flow.open('H', '家用', 'a@x.test'); await r.flow.poll(); await r.flow.press('next')
  r.w.answered.add('req-H'); r.s.code = 'AUTH-H'
  await r.flow.press('next')
  assert.deepEqual([r.s.step, r.s.canBack], ['fail', false])
})

test('#8513 用本人授權那條路也一樣：第二台還在配對時，第一台的結果照樣提示', async () => {
  const { w, flow, s } = deviceRig()
  await flow.open('H', '工作機', 'a@x.test', { route: 'device' })
  w.fetchQ = [ready]
  w.status = { nodes: [{ id: 'H', setup: { state: 'taken', detail: '' } }] }
  await flow.poll()
  w.pending = [row('mine')]
  await flow.poll()
  await flow.press('next'); s.code = 'AUTH'; await flow.press('next'); await flow.press('cancel')
  w.pending = []
  w.state = { trusted: false, paired: false }
  await flow.open('W', '家用', 'a@x.test', { route: 'device' })
  assert.equal(s.step, 'pair')
  assert.equal(flow.claims({ program: row('x').program, nodeName: '工作機', purpose: `p${mark(SID)}` }), true)
  w.status = { nodes: [{ id: 'H', setup: { state: 'done', detail: 'ok' } }] }
  await flow.poll()
  assert.deepEqual(w.notes, [['ok', DRAWER_TEXT.noteOk('工作機')]])
  assert.equal(s.step, 'pair')
})
