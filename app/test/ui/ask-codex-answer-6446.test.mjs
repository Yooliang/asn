import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { ARM_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { HOLD_MS } from '../../ui/lib/notice/hold-press.mjs'
import { createAskSession } from '../../ui/lib/notice/ask-session.mjs'
import { AsnAskBody } from '../../ui/parts/ask-box.mjs'
import { pageScreen } from '../../ui/shells/page-screen.mjs'

const PID = 'p_' + '1'.repeat(20)
const row = {
  id: '11111111-2222-3333-4444-555555555555', node: 'w', partner_id: PID, window_name: '小乙', body_hash: 'a'.repeat(64), complete: true,
  prompt_text: 'Would you like to run the following command?\n\n$ echo hello world', full_len: 63, options: [], risk: { codes: [], uncertain: true },
  options_full: [
    { n: 1, label: 'Yes, proceed (y)', kind: 'allow_once' },
    { n: 2, label: "Yes, and don't ask again for this command in this session (a)", kind: 'allow_always' },
    { n: 3, label: 'Something new', kind: 'other' },
    { n: 4, label: 'No, continue without running it (d)', kind: 'deny' },
    { n: 5, label: 'No, and tell Codex what to do differently (esc)', kind: 'deny', needs_text: true },
  ],
  expires_at: new Date(Date.now() + 600_000).toISOString(),
}

async function open(t, engine) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const friend = { id: 'f1', nick: '小乙', node: 'w', partnerId: PID, status: 'online', engine }
  const sent = []
  let session
  const m = mountComponent({
    components: { AsnAskBody },
    setup() {
      session = createAskSession({ api: { permReqList: async () => ({ requests: [row], recent: [] }), permReqDecide: async a => { sent.push(a) } }, chat: () => friend, friends: () => [friend], deviceName: () => '這台', signedIn: () => true, screen: pageScreen, say: () => {} })
      return { s: session }
    },
    template: '<asn-ask-body v-if="s.pq.cur" :ask="s.pq" :view="s.permView.value" :holding="s.permHold.state.key" :acts="s.permOn"></asn-ask-body>',
  })
  t.after(() => m.unmount())
  await session.checkPermReqs()
  t.mock.timers.tick(ARM_MS)
  await m.nextTick()
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
  const buttons = [...m.container.querySelectorAll('.m-term-opt')]
  const click = async b => { b.click(); await flush() }
  const hold = async b => {
    b.dispatchEvent(new m.window.Event('pointerdown', { bubbles: true }))
    t.mock.timers.tick(HOLD_MS * 2)
    b.dispatchEvent(new m.window.Event('pointerup', { bubbles: true }))
    await flush()
  }
  return { session, sent, buttons, click, hold, text: () => m.container.textContent }
}

test('#6446 Codex 的詢問卡：只這一次要按住才送，送出的是這一筆的編號、數字與雜湊', async t => {
  const c = await open(t, 'codex')
  assert.match(c.text(), /ASN 還判斷不了 Codex 的指令有沒有風險，看清楚再按/)
  assert.doesNotMatch(c.text(), /有編碼或拼接/)
  await c.click(c.buttons[0])
  assert.deepEqual(c.sent, [])
  await c.hold(c.buttons[0])
  assert.deepEqual(c.sent, [{ id: row.id, choiceN: 1, hash: row.body_hash }])
})

test('#6446 影響不只這一次、認不出、要打字的選項：灰掉並寫去哪裡選，怎麼按都不送', async t => {
  const c = await open(t, 'codex')
  assert.deepEqual(c.buttons.map(b => b.disabled), [false, true, true, false, true])
  assert.equal(c.text().match(/請到 Codex 視窗選/g).length, 2)
  assert.equal(c.text().match(/請到 Codex 視窗輸入/g).length, 1)
  for (const n of [2, 3, 5]) {
    await c.hold(c.buttons[n - 1])
    await c.click(c.buttons[n - 1])
    await c.session.decidePermReq(n)
  }
  assert.deepEqual(c.sent, [])
  await c.click(c.buttons[3])
  assert.deepEqual(c.sent.map(a => a.choiceN), [4])
})

test('#6446 Claude 的詢問卡不變：之後都允許照舊按住就送', async t => {
  const c = await open(t, 'claude')
  assert.deepEqual(c.buttons.map(b => b.disabled), [false, false, false, false, true])
  assert.match(c.text(), /有編碼或拼接/)
  await c.hold(c.buttons[1])
  assert.deepEqual(c.sent.map(a => a.choiceN), [2])
})
