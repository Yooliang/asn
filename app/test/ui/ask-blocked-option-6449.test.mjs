import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { ARM_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { HOLD_MS } from '../../ui/lib/notice/hold-press.mjs'
import { createAskSession } from '../../ui/lib/notice/ask-session.mjs'
import { boxView } from '../../ui/lib/notice/ask-box.mjs'
import { AsnAskBody } from '../../ui/parts/ask-box.mjs'
import { pageScreen } from '../../ui/shells/page-screen.mjs'

const ID = '11111111-2222-3333-4444-555555555555'
const H = 'a'.repeat(64)
const PID = 'p_' + '1'.repeat(20)
const TEXT = [
  'Would you like to run the following command?', '', '$ echo hello world', '',
  '  1. Yes, proceed (y)', "  2. Yes, and don't ask again for this command in this session (a)", '  3. No, continue without running it (d)', '  4. No, and tell Codex what to do differently (esc)',
].join('\n')
const full = (typed = true) => [
  { n: 1, label: 'Yes, proceed (y)', kind: 'allow_once' },
  { n: 2, label: "Yes, and don't ask again for this command in this session (a)", kind: 'allow_always' },
  { n: 3, label: 'No, continue without running it (d)', kind: 'deny' },
  { n: 4, label: 'No, and tell Codex what to do differently (esc)', kind: 'deny', ...(typed ? { needs_text: true } : {}) },
]
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

async function open(t, over = {}, engine = 'codex') {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const friend = { id: 'f1', nick: '小乙', node: 'w', partnerId: PID, status: 'online', engine }
  const row = { id: ID, node: 'w', partner_id: PID, window_name: '小乙', prompt_text: TEXT, complete: true, options: [], options_full: full(), risk: { codes: [], uncertain: false }, full_len: TEXT.length, body_hash: H, expires_at: new Date(Date.now() + 600_000).toISOString(), ...over }
  const sent = []
  let session
  const m = mountComponent({
    components: { AsnAskBody },
    setup() {
      session = createAskSession({ api: { permReqList: async () => ({ requests: [row], recent: [] }), permReqDecide: async a => { sent.push(a.choiceN) } }, chat: () => friend, friends: () => [friend], deviceName: () => '家用機', signedIn: () => true, screen: { ...pageScreen, onVisibility: () => {}, onBlur: () => {} }, say: () => {} })
      return { s: session }
    },
    template: '<asn-ask-body v-if="s.pq.cur" :ask="s.pq" :view="s.permView.value" :holding="s.permHold.state.key" :acts="s.permOn"></asn-ask-body>',
  })
  t.after(() => m.unmount())
  await session.checkPermReqs()
  t.mock.timers.tick(ARM_MS)
  await m.nextTick()
  const buttons = [...m.container.querySelectorAll('.m-term-opt')]
  const tryAll = async b => {
    const E = m.window.Event
    b.click()
    b.dispatchEvent(new E('pointerdown', { bubbles: true }))
    t.mock.timers.tick(HOLD_MS * 2)
    b.dispatchEvent(new E('pointerup', { bubbles: true }))
    for (const key of ['Enter', ' ']) {
      b.dispatchEvent(new m.window.KeyboardEvent('keydown', { key, bubbles: true }))
      t.mock.timers.tick(HOLD_MS * 2)
      b.dispatchEvent(new m.window.KeyboardEvent('keyup', { key, bubbles: true }))
    }
    await flush()
  }
  return { session, sent, buttons, tryAll, friend, root: m.container }
}

test('#6449 四個選項一個要打字：三個能按、一個灰掉，下面寫請到 Codex 視窗輸入', async t => {
  const { buttons, root } = await open(t)
  assert.deepEqual(buttons.map(b => b.disabled), [false, false, false, true])
  const why = root.querySelector('#perm-blocked-4')
  assert.equal(why.textContent.trim(), '請到 Codex 視窗輸入')
  assert.equal(buttons[3].getAttribute('aria-describedby'), why.id, '讀屏念得到原因')
  assert.equal(root.textContent.split('視窗輸入').length - 1, 1, '只有那一項寫')
})

test('#6449 點、按住、鍵盤都送不出要打字的那一項；直接叫送出也不送；其他項照常送', async t => {
  const { session, sent, buttons, tryAll } = await open(t)
  await tryAll(buttons[3])
  const o = session.permView.value.opts[3]
  session.permOn.press(o)
  session.permOn.holdStart(o)
  t.mock.timers.tick(HOLD_MS * 2)
  await session.decidePermReq(4)
  await flush()
  assert.deepEqual(sent, [])
  buttons[2].click()
  await flush()
  assert.deepEqual(sent, [3])
})

test('#6565 電腦說這一筆不能從這裡回答：選項都看得到、都不能按，下面只寫一次原因，給開終端的鈕', async t => {
  const { session, sent, buttons, tryAll, friend, root } = await open(t, { answer_in_window: true })
  assert.deepEqual(buttons.map(b => b.querySelector('.m-opt-t').textContent), full().map(o => o.label))
  assert.ok(buttons.every(b => b.disabled && b.getAttribute('aria-describedby') === 'perm-blocked'))
  assert.equal(root.querySelector('#perm-blocked').textContent.trim(), '請到 Codex 視窗回答')
  assert.equal(root.textContent.split('視窗').length - 1, 1, '原因只寫一次')
  for (const b of buttons) await tryAll(b)
  for (const n of [1, 2, 3, 4]) await session.decidePermReq(n)
  assert.deepEqual(sent, [])
  const box = canOpen => boxView({ friend, ask: session.pq, canOpen })
  assert.deepEqual([box(true).open, box(true).see, box(false).open], ['開啟終端選擇', '', ''])
})

test('#6449 沒帶標記的卡片照舊：都能按、沒有原因；廠牌名稱跟著名單，不知道就不寫', async t => {
  const { session, buttons, root } = await open(t, { options_full: full(false) }, 'claude')
  assert.ok(buttons.every(b => !b.disabled))
  assert.ok(!root.textContent.includes('視窗輸入') && !root.querySelector('#perm-blocked'))
  assert.ok(session.permView.value.opts.every(o => !('blocked' in o)))
})

for (const [engine, want] of [['grok', '請到 Grok 視窗輸入'], ['', '請到它的視窗輸入']]) {
  test(`#6449 廠牌名稱照名單寫：${want}`, async t => {
    const { root } = await open(t, {}, engine)
    assert.equal(root.querySelector('#perm-blocked-4').textContent.trim(), want)
  })
}
