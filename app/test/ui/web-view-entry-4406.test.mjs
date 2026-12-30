import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { start, waiting } from '../helpers/desk-ask-rig.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { narrowHeadView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { AsnPhoneChatHead } from '../../ui/parts/phone-frame.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'
import { FRAME_EVENT } from '../../ui/lib/term/term-remote.mjs'
import { webMineView } from '../../ui/lib/web/web-view.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'

const WHY = CATALOG['view_start.unsupported']['zh-Hant']
const LOOK_ONLY = CATALOG['view_start.look_only']['zh-Hant']
const NODE = 'pc-1'
const Terminal = class { attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} onSelectionChange() { return { dispose() {} } } hasSelection() { return false } open() {} write() {} dispose() {} }
const friendAt = (id, more = {}) => ({ id: `${NODE}/${id}`, node: NODE, agent: id, nick: id, engine: 'claude', status: 'online', partnerId: `p_${id.repeat(20).slice(0, 20)}`, ...more })

const withPane = async ({ works = true, seen = () => true, narrow = false, friend = friendAt('a'), setup = () => {} }, run) => {
  const starts = [], hub = rigHub()
  const api = webMineView({ api: { available: async () => works, start: async (...a) => { starts.push(a); return { id: 'v1', expires_s: Date.now() / 1000 + 600 } }, pause: async () => {}, stop: async () => {} }, seen })
  const m = await mountPane(backend(), [], { log: [], globals: { Terminal }, extra: V => (setup(V), { friend, noBar: narrow, selfNode: 'web-1', remoteViewApi: api, remoteInputApi: null, active: true, eventHub: hub.hub }) })
  try { await run(m, starts, async () => { hub.fire(FRAME_EVENT, { id: 'v1', text: 'hi', meta: { cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 } }); await settle(m) }) } finally { m.unmount() }
}
const WIDE = '.abtn[data-slot="window"]'
const wide = m => m.find(WIDE)
const narrowBtn = m => m.find('.m-term-switch')
const says = (m, text = WHY) => m.document.body.textContent.includes(text)
const press = async (m, el) => { await m.trigger(el, 'click'); await settle(m) }

test('#4406 網頁寬版：沒有電腦才有的功能列，也有「終端」，按下去直接看，中間不問', () => withPane({}, async (m, starts, frame) => {
  assert.equal(wide(m).getAttribute('aria-label'), '終端')
  assert.equal(wide(m).getAttribute('aria-disabled'), null)
  assertNoEl(m, '.abtn[data-slot="call"]')
  await press(m, wide(m))
  assert.deepEqual(starts.map(a => a.slice(0, 2)), [[NODE, 'a']])
  assert.equal(wide(m).getAttribute('aria-label'), '訊息')
  await frame()
  assert.equal(says(m, LOOK_ONLY), true, '講明只能看、打的字會寄成訊息')
  await press(m, wide(m))
  assert.equal(says(m, LOOK_ONLY), false)
}))

test('#4406 瀏覽器不支援：寬版、窄版的「終端」變灰，按了說明原因、再按收起，都不會發起', async () => {
  for (const [narrow, find] of [[false, wide], [true, narrowBtn]]) {
    await withPane({ works: false, narrow }, async (m, starts) => {
      assert.equal(find(m).getAttribute('aria-disabled'), 'true')
      if (!narrow) assert.equal(find(m).title, WHY)
      assert.equal(says(m), false)
      await press(m, find(m))
      assert.equal(says(m), true)
      await press(m, find(m))
      assert.equal(says(m), false)
      await press(m, find(m))
      P.friend = friendAt('b')
      await settle(m)
      assert.equal(says(m), false)
      assert.deepEqual(starts, [])
    })
  }
})

test('#4406 那台沒開 ASN、夥伴離線、雲端代理：照舊不放「終端」', async () => {
  for (const o of [{ seen: () => false }, { friend: friendAt('a', { status: 'offline' }), works: false }, { friend: friendAt('a', { engine: 'gemini' }), works: false }]) {
    await withPane(o, async m => assertNoEl(m, WIDE))
  }
})

test('#4406 夥伴先在線、那台的 ASN 晚一步才列進名單：「終端」自己出現，不用切走再回來', () => {
  const box = {}
  return withPane({ seen: () => box.on?.value === true, setup: V => { box.on = V.ref(false) } }, async m => {
    assertNoEl(m, WIDE)
    box.on.value = true
    await settle(m)
    assert.equal(wide(m)?.getAttribute('aria-label'), '終端')
  })
})

test('#4406 說明還開著時夥伴離線：那句跟著收掉', () => withPane({ works: false }, async m => {
  await press(m, wide(m))
  assert.equal(says(m), true)
  P.friend = friendAt('a', { status: 'offline' })
  await settle(m)
  assert.equal(says(m), false)
}))

test('#4406 網頁窄版看畫面時：送不出去的按鍵變灰並講原因，複製照舊', () => withPane({ narrow: true }, async (m, _starts, frame) => {
  await press(m, narrowBtn(m))
  await frame()
  assert.equal(m.find('.m-term-copy').disabled, false)
  assert.ok(m.findAll('.m-term-key').every(k => k.disabled))
  assert.equal(says(m, LOOK_ONLY), true)
}))

test('#4406 開啟中的夥伴，瀏覽器太舊：講要更新瀏覽器，不叫人去改那台的設定', () => withPane({ works: false, friend: friendAt('a', { pending: true }) }, async m => {
  assert.equal(says(m), true)
  assert.equal(says(m, '安全性'), false)
}))

test('#4406 只能看不能打字時，等選擇的框照舊請人到那台選，不寫「開啟終端選擇」', t => {
  const friend = { id: 'f3', nick: '小丁', node: 'w', device: '辦公室電腦', partnerId: 'p_' + '1'.repeat(20), status: 'online', psm: waiting }
  for (const [bar, mode] of [[{ remote: true, lookOnly: true }, 'away'], [{ remote: true }, 'open']]) {
    const a = start(t, { friend, roster: [friend], bar })
    assert.equal(a.ask.askBox.value.mode, mode)
    t.mock.timers.reset()
  }
})

test('#4406 現代外觀與窄版標題列的「終端」：不能看時變灰，按了照樣送出去讓人看到原因', async () => {
  const head = mountComponent(AsnPhoneChatHead, { friend: friendAt('a'), avatar: 'x', view: narrowHeadView({ friend: friendAt('a'), skin: 'line', term: { label: '終端', line: 'term', on: false, off: WHY } }) })
  const bar = mountComponent(ActionBar, { friend: friendAt('a'), selfNode: 'web-1', skin: 'modern', term: { ready: false, why: WHY } })
  try {
    for (const [m, sel] of [[head, '.m-head-term'], [bar, '.mbtn[data-slot="term"]']]) {
      assert.equal(m.find(sel).getAttribute('aria-disabled'), 'true')
      await m.trigger(m.find(sel), 'click')
      assert.equal(m.emitted('term').length, 1)
    }
  } finally { head.unmount(); bar.unmount() }
})
