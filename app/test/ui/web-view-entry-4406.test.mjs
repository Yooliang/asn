import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'
import { narrowHeadView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { AsnPhoneChatHead } from '../../ui/parts/phone-frame.mjs'
import { rigHub } from '../helpers/rig-hub.mjs'
import { FRAME_EVENT } from '../../ui/lib/term/term-remote.mjs'
import { webMineView } from '../../ui/lib/web/web-view.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'

const WHY = CATALOG['view_start.unsupported']['zh-Hant']
const NODE = 'pc-1'
const Terminal = class { attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} onSelectionChange() { return { dispose() {} } } hasSelection() { return false } onData() {} open() {} write() {} dispose() {} }
const friendAt = (id, more = {}) => ({ id: `${NODE}/${id}`, node: NODE, agent: id, nick: id, engine: 'claude', status: 'online', partnerId: `p_${id.repeat(20).slice(0, 20)}`, ...more })

const withPane = async ({ works = true, seen = () => true, narrow = false, friend = friendAt('a'), setup = () => {} }, run) => {
  const starts = [], hub = rigHub(), typed = { starts: [], sent: [] }
  const input = { start: async (...a) => { typed.starts.push(a); return { id: 'i1', expires_s: Date.now() / 1000 + 600 } }, send: async (...a) => { typed.sent.push(a) }, pause: async () => {}, stop: async () => {} }
  const api = webMineView({ api: { available: async () => works, start: async (...a) => { starts.push(a); return { id: 'v1', expires_s: Date.now() / 1000 + 600 } }, pause: async () => {}, stop: async () => {} }, seen })
  const m = await mountPane(backend(), [], { log: [], globals: { Terminal }, extra: V => (setup(V), { friend, noBar: narrow, selfNode: 'web-1', remoteViewApi: api, remoteInputApi: input, active: true, eventHub: hub.hub }) })
  try { await run(m, starts, async (id = 'v1') => { hub.fire(FRAME_EVENT, { id, text: 'hi', meta: { cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 } }); await settle(m) }, typed) } finally { m.unmount() }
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
  await press(m, wide(m))
  assert.equal(wide(m).getAttribute('aria-label'), '終端')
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

test('#4406 網頁打字：看著畫面打一句按送出，直接打進那台，不寄成訊息，中間不問', () => withPane({}, async (m, _starts, frame, typed) => {
  await press(m, wide(m))
  await frame()
  const box = m.find('textarea')
  assert.match(box.placeholder, /送出即打字/)
  box.value = 'ls'
  await m.trigger(box, 'input')
  await m.trigger(m.find('.composer'), 'submit')
  await settle(m)
  assert.deepEqual(typed.starts.map(a => a.slice(0, 2)), [[NODE, 'a']])
  await frame('i1')
  for (let i = 0; i < 40 && typed.sent.length < 2; i++) await new Promise(r => setTimeout(r, 25))
  assert.equal(typed.sent.map(a => a[1]).join(''), 'ls\r')
  assert.ok(typed.sent.every(a => a[0] === 'i1'))
  assert.deepEqual(m.emitted('send') ?? [], [], '不寄成訊息')
}))

test('#4406 網頁的名單頁把打字交給對話窗格，不因為是網頁就拿掉', () => {
  const src = readFileSync(new URL('../../ui/pages/list/core-roster.mjs', import.meta.url), 'utf8')
  assert.match(src, /remoteInput: remoteInputApi[^\n]*\} = transportsFor\(caps\)/)
  assert.match(src, /^export \{ remoteInputApi as deskRemoteInput \}$/m)
})

test('#4406 網頁窄版看畫面時：按鍵按得了，按了就打進那台', () => withPane({ narrow: true }, async (m, _starts, frame, typed) => {
  await press(m, narrowBtn(m))
  await frame()
  const keys = m.findAll('.m-term-key')
  assert.ok(keys.length > 0 && keys.every(k => !k.disabled))
  await press(m, keys.find(k => k.textContent.includes('Enter')))
  await frame('i1')
  assert.deepEqual(typed.sent.map(a => a.slice(0, 2)), [['i1', '\r']])
}))

test('#4406 開啟中的夥伴，瀏覽器太舊：講要更新瀏覽器，不叫人去改那台的設定', () => withPane({ works: false, friend: friendAt('a', { pending: true }) }, async m => {
  assert.equal(says(m), true)
  assert.equal(says(m, '安全性'), false)
}))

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
