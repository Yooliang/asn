import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createClockBack, keepHandlersOnClockBack } from '../../ui/lib/core/clock-back.mjs'
import { createRowPress } from '../../ui/lib/roster/row-press.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const MIN = 60_000, real = Date.now
let shift = 0
Date.now = () => real() + shift
const pal = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '佩佩', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) }
const fire = (el, type, more = {}) => el.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), more))
const settle = async m => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }

async function pane(t) {
  shift = 0
  const got = []
  const m = mountComponent(ChatPane, V => V.reactive({
    friend: pal, me: { nick: '小寶' }, noBar: true, active: true, phone: true,
    photoApi: { fetch: async id => { got.push(id); return { data_url: 'data:image/webp;base64,AAAA' } } },
    log: [{ k: 'them', id: 'm1', t: real(), text: '看這裡' }, { k: 'them', id: 'm2', t: real(), text: '', photos: [{ id: '00000000-0000-4000-8000-000000000001', kind: 'image', name: 'a.webp', bytes: 9e6, width: 10, height: 10 }] }],
  }), { globals: { requestAnimationFrame: f => setTimeout(f) } })
  if (!pane.on) { pane.on = true; keepHandlersOnClockBack(window) }
  t.after(() => m.unmount())
  await settle(m)
  return { m, got, body: () => m.find('.msg[data-i="0"] .m-body'), on: () => m.find('.msg[data-i="0"]').classList.contains('act-on') }
}

test('#8449 時鐘往回撥十分鐘：訊息照樣點得開、照片下載鈕照樣按得動', async t => {
  const w = await pane(t)
  shift = -10 * MIN
  fire(w.body(), 'click')
  await settle(w.m)
  assert.equal(w.on(), true)
  fire(w.m.find('.att-pill') ?? w.m.find('.photo'), 'click')
  await settle(w.m)
  assert.equal(w.got.length, 1)
})

test('#8449 長按開過選單後時鐘才往回撥：只吃掉放開那一下，之後照樣點得動', async t => {
  const w = await pane(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  fire(w.body(), 'pointerdown', { pointerType: 'touch', clientX: 5, clientY: 5 })
  t.mock.timers.tick(600)
  t.mock.timers.reset()
  fire(w.body(), 'pointerup', { pointerType: 'touch' })
  await settle(w.m)
  assert.ok(document.querySelector('.msg-menu'), '長按真的開了選單')
  fire(w.body(), 'click')
  await settle(w.m)
  assert.equal(w.on(), false, '放開那一下吃掉')
  shift = -10 * MIN
  fire(w.body(), 'click')
  await settle(w.m)
  assert.equal(w.on(), true)
})

test('#8449 長按過一次、時鐘往回撥之後只是輕點：不當成又長按了一次', () => {
  let at = 1e12, due = null
  const hits = [], p = createRowPress({ now: () => at, setTimer: f => { due = f; return 1 }, clearTimer: () => { due = null }, onLong: id => hits.push(id) })
  p.down('a', { pointerType: 'touch' }); due(); p.up()
  assert.equal(p.swallowClick(), true)
  at -= 10 * MIN
  p.down('a', { pointerType: 'touch' }); p.up()
  assert.equal(p.swallowClick(), false)
  p.down('a', { pointerType: 'touch' }); p.menu('a', { clientX: 1, clientY: 1 })
  assert.deepEqual(hits, ['a', 'a'], '系統叫出選單照樣開')
})

test('#8449 往回撥多久就照顧多久，追過去之後恢復原樣；小抖動、往前撥、電腦睡醒都不算', () => {
  let wall = 1e12, mono = 0
  const pass = (ms, jump = 0) => { mono += ms; wall += ms + jump }
  const back = createClockBack({ now: () => wall, mono: () => mono })
  assert.equal(back(), false)
  pass(5000, -300); assert.equal(back(), false, '小抖動')
  pass(5000, 60 * MIN); assert.equal(back(), false, '往前撥、睡醒')
  pass(1000, -10 * MIN); assert.equal(back(), true)
  pass(5 * MIN); assert.equal(back(), true)
  pass(1000, -10 * MIN); assert.equal(back(), true, '又往回一次')
  pass(14 * MIN); assert.equal(back(), true)
  pass(2 * MIN); assert.equal(back(), false, '追過去了')
  pass(1000, -2 * MIN); assert.equal(back(), true, '之後再往回撥一樣認得')
})

test('#8449 有按鈕的每個進入點都接上', () => {
  const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  for (const f of ['list', 'chat', 'panel', 'onboard']) assert.match(read(`pages/${f}/${f}.js`), /\nkeepHandlersOnClockBack\(window\)/, f)
  assert.match(read('lib/liff/liff-boot.mjs'), /\n  keepHandlersOnClockBack\(page\)/)
})
