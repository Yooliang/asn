// 回答夥伴詢問的狀態抽成共用（asn#2439）：真的跑一次那份狀態，不只看原始碼。手機用它，之後電腦的框也用它。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { ARM_MS, POLL_MS, RESULT_EVERY_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { HOLD_MS } from '../../ui/lib/notice/hold-press.mjs'
import { createAskSession } from '../../ui/lib/notice/ask-session.mjs'
import { pageScreen } from '../../ui/shells/page-screen.mjs'

const ID = '11111111-2222-3333-4444-555555555555'
const H = 'a'.repeat(64)
const PID = 'p_' + '1'.repeat(20)
const SENT = { id: ID, choiceN: 1, hash: H }
const friend = { id: 'f1', nick: '小乙', node: 'w', partnerId: PID, status: 'online' }
const request = () => ({ id: ID, node: 'w', partner_id: PID, window_name: '小乙', prompt_text: 'Do you want?', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], body_hash: H, expires_at: new Date(Date.now() + 600_000).toISOString() })
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

// 一頁正在看那位的對話；後台有一筆在等。決定送出去之後，那筆從清單移到最近結束的
function start(t, { signedIn = () => true, blocked = () => false, detail = undefined } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const sent = [], said = [], recent = []
  let requests = [request()], listed = 0, session
  const api = {
    permReqList: async () => { listed++; return { requests, recent } },
    permReqDecide: async a => { sent.push(a); requests = []; recent.push({ id: a.id, status: 'done', detail }) },
  }
  // 這份狀態跟頁面一樣長、自己不拆監聽；測試之間要拆，不然上一支的狀態會在下一支裡跟著動、清掉人家的計時器
  const offs = []
  const screen = {
    visible: pageScreen.visible,
    onVisibility: fn => { pageScreen.onVisibility(fn); offs.push(() => document.removeEventListener('visibilitychange', fn)) },
    onBlur: fn => { pageScreen.onBlur(fn); offs.push(() => window.removeEventListener('blur', fn)) },
  }
  const m = mountComponent({
    setup() {
      session = createAskSession({ api, chat: () => friend, friends: () => [friend], deviceName: () => '家用機', signedIn, screen, blocked, say: x => said.push(x) })
      return () => null
    },
  })
  t.after(() => { offs.forEach(off => off()); m.unmount() })
  return { s: session, m, sent, said, listed: () => listed }
}

test('框放上去要等一下才能按；按了只送編號、數字、雜湊', async t => {
  const { s, sent } = start(t)
  await s.checkPermReqs()
  assert.equal(s.pq.cur?.id, ID)
  await s.decidePermReq(1)
  assert.deepEqual(sent, [], '剛放上去還不能按')
  t.mock.timers.tick(ARM_MS)
  await s.decidePermReq(1)
  assert.deepEqual(sent, [SENT])
})

test('自己會定時查：不用別人叫，框就出來', async t => {
  const { s } = start(t)
  assert.equal(s.pq.cur, null)
  t.mock.timers.tick(POLL_MS)
  await flush()
  assert.equal(s.pq.cur?.id, ID)
})

test('結果回來：在那位的對話留一行、收框', async t => {
  const { s, m, said } = start(t)
  await s.checkPermReqs()
  t.mock.timers.tick(ARM_MS)
  await s.decidePermReq(1)
  t.mock.timers.tick(RESULT_EVERY_MS)
  await flush()
  await m.nextTick()
  assert.deepEqual(said, [{ text: '已選擇第 1 項', friendId: 'f1', record: true }])
  assert.equal(s.pq.cur, null)
})

// #3163：電腦說後台記過了就不另寫；沒記到（超過每小時額度、舊版電腦）照舊自己記一行
for (const [name, detail, lines] of [['電腦說記過了（noted）', 'noted', 0], ['電腦沒記到（超過額度、舊版）', '', 1]]) {
  test(`${name}：按的那台寫 ${lines} 行`, async t => {
    const { s, m, said } = start(t, { detail })
    await s.checkPermReqs()
    t.mock.timers.tick(ARM_MS)
    await s.decidePermReq(1)
    t.mock.timers.tick(RESULT_EVERY_MS)
    await flush()
    await m.nextTick()
    assert.equal(s.pq.cur, null, '前提：結果收到、框收掉')
    assert.equal(said.filter(x => x.record).length, lines)
  })
}

test('按住到一半視窗失去焦點就取消，不會在背景按滿送出', async t => {
  const { s, m, sent } = start(t)
  await s.checkPermReqs()
  t.mock.timers.tick(ARM_MS)
  s.permOn.holdStart({ n: 1, hold: true })
  m.window.dispatchEvent(new m.window.Event('blur'))
  t.mock.timers.tick(HOLD_MS * 2)
  await flush()
  assert.deepEqual(sent, [])
  s.permOn.holdStart({ n: 1, hold: true })
  t.mock.timers.tick(HOLD_MS)
  await flush()
  assert.deepEqual(sent, [SENT], '沒被打斷、按滿了才送')
})

test('切到背景：按到一半取消、不再查清單；回到前景才查', async t => {
  const { s, m, sent, listed } = start(t)
  await s.checkPermReqs()
  t.mock.timers.tick(ARM_MS)
  s.permOn.holdStart({ n: 1, hold: true })
  Object.defineProperty(m.document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  t.after(() => { delete m.document.visibilityState })
  m.document.dispatchEvent(new m.window.Event('visibilitychange'))
  const before = listed()
  t.mock.timers.tick(POLL_MS * 2)
  await flush()
  assert.deepEqual(sent, [])
  assert.equal(listed(), before, '看不到的時候不查')
  delete m.document.visibilityState
  m.document.dispatchEvent(new m.window.Event('visibilitychange'))
  await flush()
  assert.ok(listed() > before, '回到前景馬上查')
})

test('有別的東西蓋著畫面時不放框', async t => {
  const { s } = start(t, { blocked: () => true })
  await s.checkPermReqs()
  assert.equal(s.pq.cur, null)
})

test('沒登入不查清單', async t => {
  const { s, listed } = start(t, { signedIn: () => false })
  await s.checkPermReqs()
  t.mock.timers.tick(POLL_MS)
  await flush()
  assert.equal(listed(), 0)
})
