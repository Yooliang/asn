import test from 'node:test'
import assert from 'node:assert/strict'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }
const friend = n => ({ id: `M1/p${n}`, node: 'M1', agent: `a${n}`, nick: `夥伴${n}`, engine: 'claude', status: 'idle', partnerId: 'p_' + String(n).repeat(20) })
const fileOf = (name, type = 'text/plain') => new File(['abc'], name, { type })

function stubEnv(t) {
  const urls = { made: [], revoked: [] }
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, bmp: globalThis.createImageBitmap, info: console.info }
  let n = 0
  URL.createObjectURL = () => { const u = `blob:keep-${++n}`; urls.made.push(u); return u }
  URL.revokeObjectURL = u => { urls.revoked.push(u) }
  console.info = () => {}
  t.after(() => { URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; globalThis.createImageBitmap = saved.bmp; console.info = saved.info })
  return urls
}

async function open(t) {
  const calls = []
  let S = null
  const Wrap = {
    props: ['s'],
    setup: p => () => (p.s.show
      ? Vue.h(ChatPane, {
        friend: p.s.friend, log: p.s.log, noBar: true, phone: true, active: true,
        onAttach: (photo, caption, done) => calls.push({ photo, caption, done }),
      })
      : null),
  }
  const m = mountComponent(Wrap, V => ({ s: (S = V.reactive({ show: true, friend: friend(1), log: [] })) }))
  const urls = stubEnv(t)
  await settle(m)
  const pend = () => m.findAll('.pend-att')
  const states = () => pend().map(el => el.getAttribute('data-state'))
  const pick = async files => {
    const input = m.find('input[type="file"][multiple]')
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    await m.trigger(input, 'change')
    await waitFor(() => calls.length > 0 || states().includes('fail'), { what: '選好的檔案處理完' })
    await settle(m)
  }
  const leave = async () => { S.show = false; await settle(m); assertNoEl(m, '.pend-att', '退回清單後窗格整個卸掉') }
  const enter = async n => { S.friend = friend(n); S.show = true; await settle(m) }
  t.after(() => { for (const c of calls) c.done({ ok: true }); m.unmount() })
  return { m, S: () => S, calls, urls, pend, states, pick, leave, enter }
}

test('#6129 傳送中退回清單、失敗才回來：暫存那則還在，重送與刪除照常能按，別的對話看不到', async t => {
  const w = await open(t)
  await w.pick([fileOf('報價單.txt')])
  assert.deepEqual(w.states(), ['busy'])
  await w.leave()
  w.calls[0].done({ ok: false, error: '傳不出去' })
  await settle(w.m)
  await w.enter(2)
  assert.equal(w.pend().length, 0, '二號的對話裡看不到一號的暫存那則')
  await w.leave()
  await w.enter(1)
  assert.deepEqual(w.states(), ['fail'], '回來後失敗的暫存那則還在')
  assert.ok(w.pend()[0].textContent.includes('報價單.txt'))
  assert.deepEqual([...w.pend()[0].querySelectorAll('[data-act]')].map(b => b.getAttribute('data-act')), ['retry', 'remove'])
  await w.m.trigger(w.pend()[0].querySelector('[data-act="retry"]'), 'click')
  await waitFor(() => w.calls.length === 2, { what: '重送再發一次' })
  await settle(w.m)
  assert.equal(w.calls[1].photo, w.calls[0].photo, '重送用同一份已處理的內容')
  assert.deepEqual(w.states(), ['busy'])
  w.S().log = [{ k: 'me', text: '', t: Date.now(), photos: [{ id: 'att-1', kind: 'file', name: '報價單.txt', mime: 'text/plain', bytes: 3 }] }]
  w.calls[1].done({ ok: true })
  await waitFor(() => w.pend().length === 0, { what: '重送成功後暫存那則移掉' })
})

test('#6129 傳送中退回清單、成功才回來：不留暫存那則，只剩正式那則', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt')])
  assert.deepEqual(w.states(), ['busy'])
  await w.leave()
  w.S().log = [{ k: 'me', text: '', t: Date.now(), photos: [{ id: 'att-2', kind: 'file', name: 'a.txt', mime: 'text/plain', bytes: 3 }] }]
  w.calls[0].done({ ok: true })
  await settle(w.m)
  await w.enter(1)
  await waitFor(() => w.pend().length === 0, { what: '成功後暫存那則移掉' })
  await settle(w.m)
  assert.equal(w.m.findAll('.filecard').length, 1, '只剩正式那一則')
})

test('#6129 失敗的暫存那則退出窗格不釋放預覽網址，頁面關閉才釋放並清掉', async t => {
  const w = await open(t)
  globalThis.createImageBitmap = async () => { throw new Error('壞掉') }
  await w.pick([fileOf('相片.png', 'image/png')])
  assert.deepEqual(w.states(), ['fail'])
  assert.equal(w.pend()[0].querySelector('img').getAttribute('src'), w.urls.made[0])
  await w.leave()
  assert.ok(!w.urls.revoked.includes(w.urls.made[0]), '窗格卸掉不能釋放預覽網址，回來還要看')
  await w.enter(1)
  assert.deepEqual(w.states(), ['fail'])
  assert.equal(w.pend()[0].querySelector('img').getAttribute('src'), w.urls.made[0], '回來預覽圖還在')
  await w.leave()
  w.m.window.dispatchEvent(new w.m.window.Event('pagehide'))
  assert.ok(w.urls.revoked.includes(w.urls.made[0]), '頁面關閉要釋放預覽網址')
  await w.enter(1)
  assert.equal(w.pend().length, 0, '頁面關閉後暫存那則清掉')
})

test('#6129 排隊中的附件退出窗格不被丟掉：前一個在外面失敗，後一個等回來才接著送，兩則都在', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt'), fileOf('b.txt')])
  assert.deepEqual(w.states(), ['busy', 'wait'])
  await w.leave()
  w.calls[0].done({ ok: false, error: '傳不出去' })
  await settle(w.m)
  assert.equal(w.calls.length, 1, '窗格不在時排隊的第二個不硬送')
  await w.enter(1)
  await waitFor(() => w.calls.length === 2, { what: '回來後第二個接著送' })
  await settle(w.m)
  assert.deepEqual(w.states(), ['fail', 'busy'])
  w.calls[1].done({ ok: false, error: '傳不出去' })
  await settle(w.m)
  assert.deepEqual(w.states(), ['fail', 'fail'], '回來後兩則失敗的暫存那則都在')
})
