import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { SENT_HOLD_MS } = await import('../../ui/lib/photo/pending-attach.mjs')

const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }
const yieldLoop = () => new Promise(resolve => setTimeout(resolve, 0))
const friend = (n, extra = {}) => ({ id: `M1/p${n}`, node: 'M1', agent: `a${n}`, nick: `夥伴${n}`, engine: 'claude', status: 'idle', partnerId: 'p_' + String(n).repeat(20), ...extra })
const fileOf = (name, type = 'text/plain') => new File(['abc'], name, { type })
const mineRow = (id, name, extra = {}) => ({ k: 'me', text: '', t: Date.now(), photos: [{ id, kind: 'file', name, mime: 'text/plain', bytes: 3 }], ...extra })

function stubEnv(t) {
  const urls = { made: [], revoked: [] }
  const saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, bmp: globalThis.createImageBitmap, info: console.info }
  const infos = []
  let n = 0
  URL.createObjectURL = () => { const u = `blob:pend-${++n}`; urls.made.push(u); return u }
  URL.revokeObjectURL = u => { urls.revoked.push(u) }
  console.info = (...a) => { infos.push(a.map(String).join(' ')) }
  t.after(() => { URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; globalThis.createImageBitmap = saved.bmp; console.info = saved.info })
  return { urls, infos }
}

function stubCanvas(m) {
  const proto = m.window.HTMLCanvasElement.prototype
  const saved = { getContext: proto.getContext, toBlob: proto.toBlob, toDataURL: proto.toDataURL }
  proto.getContext = () => ({ imageSmoothingQuality: '', drawImage() {} })
  proto.toBlob = function toBlob(cb) { setTimeout(() => cb(new Blob(['x'.repeat(50)], { type: 'image/webp' })), 0) }
  proto.toDataURL = () => 'data:image/webp;base64,AAAA'
  globalThis.createImageBitmap = async () => ({ width: 40, height: 30, close() {} })
  return () => { proto.getContext = saved.getContext; proto.toBlob = saved.toBlob; proto.toDataURL = saved.toDataURL }
}

async function open(t, { log = [] } = {}) {
  let P = null
  const m = mountComponent(ChatPane, V => (P = V.reactive({
    friend: friend(1), log, noBar: true, phone: false, active: true,
  })))
  const callsOf = () => m.emitted('attach').map(([photo, caption, done]) => ({ photo, caption, done }))
  const env = stubEnv(t)
  await settle(m)
  const pend = () => m.findAll('.pend-att')
  const states = () => pend().map(el => el.getAttribute('data-state'))
  const pick = async (files, until = () => callsOf().length > 0 || states().includes('fail')) => {
    const input = m.find('input[type="file"][multiple]')
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    await m.trigger(input, 'change')
    await waitFor(until, { what: '選好的檔案處理完' })
    await settle(m)
  }
  const answer = async (i, result) => { callsOf()[i].done(result); await settle(m) }
  const press = async (key, at = 0) => { await m.trigger(pend()[at].querySelector(`[data-act="${key}"]`), 'click'); await settle(m) }
  t.after(() => { for (const c of callsOf()) c.done({ ok: true }); m.unmount() })
  return { m, P: () => P, get calls() { return callsOf() }, pick, pend, states, press, answer, ...env }
}

test('#6049 選好檔案、回應還沒來：對話最下面就先有一則「傳送中」的暫存那則', async t => {
  const w = await open(t, { log: [{ k: 'them', text: '你好', t: Date.now() }] })
  await w.pick([fileOf('報價單.txt')])
  assert.equal(w.pend().length, 1)
  assert.deepEqual(w.states(), ['busy'])
  const text = w.pend()[0].textContent
  assert.ok(text.includes('報價單.txt'), `暫存那則要寫檔名：${text}`)
  assert.ok(text.includes('傳送中'), `暫存那則要寫傳送中：${text}`)
  assert.equal(w.calls.length, 1, '上傳照舊只發一次')
  const last = w.m.find('.msg[data-i="0"]'), row = w.m.find('.pend-msg')
  assert.ok(last && row && (last.compareDocumentPosition(row) & 4), '暫存那則在最後一則記錄的後面')
  assert.equal(w.P().log.length, 1, '暫存那則不寫進記錄')
})

test('#6049 一次選好幾個：每個一則，輪到的傳送中、還沒輪到的等待中；前一個失敗不擋後面的', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt'), fileOf('b.txt'), fileOf('c.txt')])
  assert.deepEqual(w.states(), ['busy', 'wait', 'wait'])
  assert.ok(w.pend()[1].textContent.includes('等待中'))
  await w.answer(0, { ok: false, error: '傳不出去' })
  await waitFor(() => w.calls.length === 2, { what: '第二個接著送' })
  await settle(w.m)
  assert.deepEqual(w.states(), ['fail', 'busy', 'wait'])
})

test('#6049 成功：正式那則先進了記錄，暫存那則就移掉，只剩一則', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt')])
  w.P().log = [mineRow('att-1', 'a.txt')]
  await w.answer(0, { ok: true })
  await waitFor(() => w.pend().length === 0, { what: '暫存那則移掉' })
  await settle(w.m)
  assert.equal(w.m.findAll('.filecard').length, 1, '只剩正式那一則')
})

test('#6049 成功：回報先到、正式那則晚一步進記錄，這段時間暫存那則留著，不閃也不重複', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt')])
  await w.answer(0, { ok: true })
  await yieldLoop(); await settle(w.m)
  assert.equal(w.pend().length, 1, '正式那則還沒來，暫存那則不能先走')
  w.P().log = [mineRow('att-1', 'a.txt')]
  await waitFor(() => w.pend().length === 0, { what: '正式那則進記錄後暫存那則移掉' })
  await settle(w.m)
  assert.equal(w.m.findAll('.filecard').length, 1)
})

test('#6049 保險：正式那則一直沒出現，過了時限也會把暫存那則移掉並寫 log', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt')])
  await w.answer(0, { ok: true })
  await waitFor(() => w.pend().length === 0, { timeout: SENT_HOLD_MS + 2000, what: '過了時限移掉暫存那則' })
  assert.ok(w.infos.some(s => s.includes('[ASN]') && s.includes('暫存')), `要有 [ASN] 開頭的 log：${w.infos.join('｜')}`)
})

test('#6049 失敗：留在那則上、寫白話原因與重送、刪除；不自己消失；原文寫進 log；重送用同一份已處理的內容', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt')])
  await w.answer(0, { ok: false, error: 'quota_exceeded' })
  await waitFor(() => w.states()[0] === 'fail', { what: '那則換成失敗' })
  await yieldLoop(); await settle(w.m)
  assert.deepEqual(w.states(), ['fail'], '失敗不會自己消失')
  const text = w.pend()[0].textContent
  assert.ok(text.includes('沒有傳出去'), text)
  assert.ok(text.includes('空間滿了'), `要寫白話原因：${text}`)
  assert.deepEqual([...w.pend()[0].querySelectorAll('[data-act]')].map(b => b.getAttribute('data-act')), ['retry', 'remove'])
  assert.ok(w.infos.some(s => s.includes('[ASN]') && s.includes('quota_exceeded')), `原文要寫進 log：${w.infos.join('｜')}`)
  await w.press('retry')
  await waitFor(() => w.calls.length === 2, { what: '重送再發一次' })
  assert.equal(w.calls[1].photo, w.calls[0].photo, '重送用同一份已處理的內容，不重新處理')
  assert.equal(w.calls[1].caption, '')
  assert.deepEqual(w.states(), ['busy'])
  w.P().log = [mineRow('att-9', 'a.txt')]
  await w.answer(1, { ok: true })
  await waitFor(() => w.pend().length === 0, { what: '重送成功後暫存那則移掉' })
})

test('#6049 失敗後按刪除：暫存那則移掉，不再送', async t => {
  const w = await open(t)
  await w.pick([fileOf('a.txt')])
  await w.answer(0, { ok: false, error: '傳不出去' })
  await waitFor(() => w.states()[0] === 'fail', { what: '那則換成失敗' })
  await w.press('remove')
  assert.equal(w.pend().length, 0)
  assert.equal(w.calls.length, 1)
})

test('#6049 圖片處理就失敗：預覽圖還在、重送會重新處理原檔、刪除時釋放預覽網址', async t => {
  const w = await open(t)
  let reads = 0
  globalThis.createImageBitmap = async () => { reads++; throw new Error('壞掉') }
  await w.pick([fileOf('相片.png', 'image/png')])
  assert.deepEqual(w.states(), ['fail'])
  assert.equal(w.calls.length, 0, '處理失敗就沒有送出去')
  assert.equal(w.pend()[0].querySelector('img').getAttribute('src'), w.urls.made[0])
  assert.ok(w.pend()[0].textContent.includes('讀不了這個圖片檔'))
  await w.press('retry')
  await waitFor(() => reads === 2 && w.states()[0] === 'fail', { what: '重送從原檔重新處理' })
  await w.press('remove')
  assert.equal(w.pend().length, 0)
  assert.deepEqual(w.urls.revoked, [w.urls.made[0]], '刪除時釋放預覽網址')
})

test('#6049 圖片成功：先看到本機預覽與傳送中，換成正式那則後釋放預覽網址', async t => {
  const w = await open(t)
  t.after(stubCanvas(w.m))
  await w.pick([fileOf('相片.png', 'image/png')])
  assert.equal(w.calls.length, 1)
  assert.equal(w.calls[0].photo.kind, 'image')
  assert.equal(w.pend()[0].querySelector('img').getAttribute('src'), w.urls.made[0])
  assert.ok(w.pend()[0].textContent.includes('傳送中'))
  assert.deepEqual(w.urls.revoked, [])
  w.P().log = [{ k: 'me', text: '', t: Date.now(), photos: [{ id: 'att-img', kind: 'image', name: '相片.webp', mime: 'image/webp', bytes: 50, width: 40, height: 30 }] }]
  await w.answer(0, { ok: true })
  await waitFor(() => w.pend().length === 0, { what: '暫存那則移掉' })
  assert.deepEqual(w.urls.revoked, [w.urls.made[0]], '換成正式那則後釋放預覽網址')
})

test('#6049 貼上或截圖標註完按傳送：同樣先放暫存那則，失敗也留在那則上能重送', async t => {
  const w = await open(t)
  t.after(stubCanvas(w.m))
  const vm = w.m.container._vnode.component.subTree.component.proxy
  const blob = new Blob(['x'], { type: 'image/png' })
  vm.annot = { blob, name: 'shot.png', busy: false, msg: '' }
  await vm.annotDone({ blob, caption: '這張給你' })
  await waitFor(() => w.calls.length === 1, { what: '標註完的圖發出去' })
  await settle(w.m)
  assert.deepEqual(w.states(), ['busy'])
  assert.equal(w.calls[0].caption, '這張給你')
  assert.equal(w.calls[0].photo.kind, 'image')
  assert.equal(w.pend()[0].querySelector('img').getAttribute('src'), w.urls.made[0])
  await w.answer(0, { ok: false, error: '傳不出去' })
  await waitFor(() => w.states()[0] === 'fail', { what: '那則換成失敗' })
  await waitFor(() => vm.draft === '這張給你', { what: '失敗後說明還給輸入框' })
  await w.press('retry')
  await waitFor(() => w.calls.length === 2, { what: '重送再發一次' })
  assert.equal(w.calls[1].photo, w.calls[0].photo)
})

test('#6049 標註完按傳送失敗：輸入框已經有新打的字就不蓋掉；成功就不還字', async t => {
  const w = await open(t)
  t.after(stubCanvas(w.m))
  const vm = w.m.container._vnode.component.subTree.component.proxy
  const blob = new Blob(['x'], { type: 'image/png' })
  vm.annot = { blob, name: 'shot.png', busy: false, msg: '' }
  await vm.annotDone({ blob, caption: '這張給你' })
  await waitFor(() => w.calls.length === 1, { what: '標註完的圖發出去' })
  vm.draft = '接著打的新字'
  await settle(w.m)
  await w.answer(0, { ok: false, error: '傳不出去' })
  await waitFor(() => w.states()[0] === 'fail', { what: '那則換成失敗' })
  assert.equal(vm.draft, '接著打的新字', '輸入框有新字就不蓋掉')
  vm.annot = { blob, name: 'shot2.png', busy: false, msg: '' }
  vm.draft = ''
  await vm.annotDone({ blob, caption: '第二張' })
  await waitFor(() => w.calls.length === 2, { what: '第二張發出去' })
  await w.answer(1, { ok: true })
  await settle(w.m)
  assert.equal(vm.draft, '', '成功就不把說明還回輸入框')
})

test('#6049 傳到一半換到別的對話：別人的對話看不到這則，換回來還在', async t => {
  const w = await open(t)
  await w.pick([fileOf('給一號.txt')])
  assert.equal(w.pend().length, 1)
  w.P().friend = friend(2)
  await settle(w.m)
  assert.equal(w.pend().length, 0, '二號的對話裡看不到一號的暫存那則')
  w.P().friend = friend(1)
  await settle(w.m)
  assert.equal(w.pend().length, 1)
  assert.deepEqual(w.states(), ['busy'])
})

test('#6049 暫存那則只活在畫面端：不寫進記錄、不碰 Core', async () => {
  const src = ['ui/lib/chat/chatpane/pane-pending.mjs', 'ui/lib/photo/att-pending.mjs', 'ui/lib/photo/pending-attach.mjs']
    .map(f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')).join('\n')
  assert.doesNotMatch(src, /core\.mjs|sendAttachment|props\.log\.push|\.logs\b/, '暫存那則不碰記錄與存檔')
})

test('#6049 沒有預覽的圖：預覽載不出來就退回檔案卡，不留破圖', async t => {
  const w = await open(t)
  globalThis.createImageBitmap = async () => new Promise(() => {})
  await w.pick([fileOf('相片.png', 'image/png')], () => w.pend().length > 0)
  const img = w.pend()[0].querySelector('img')
  assert.ok(img)
  await w.m.trigger(img, 'error')
  await settle(w.m)
  assertNoEl(w.pend()[0], 'img', '預覽載不出來就不畫圖')
  assert.ok(w.pend()[0].querySelector('.pend-file'))
})

test('#7457 貼圖把說明清掉再傳：只送圖，輸入框的字留著；直接傳或改過說明才清輸入框', async t => {
  const w = await open(t)
  t.after(stubCanvas(w.m))
  const vm = w.m.container._vnode.component.subTree.component.proxy
  const blob = new Blob(['x'], { type: 'image/png' })
  vm.draft = '這句不要當說明'
  vm.annot = { blob, name: 'paste.png', busy: false, msg: '' }
  await vm.annotDone({ blob, caption: '' })
  await waitFor(() => w.calls.length === 1, { what: '清掉說明後圖發出去' })
  assert.equal(w.calls[0].caption, '', '說明清掉就不帶字')
  assert.equal(vm.draft, '這句不要當說明', '輸入框的字留著')
  await w.answer(0, { ok: true })
  vm.annot = { blob, name: 'paste.png', busy: false, msg: '' }
  await vm.annotDone({ blob, caption: '這句不要當說明' })
  await waitFor(() => w.calls.length === 2, { what: '直接傳送圖發出去' })
  assert.equal(w.calls[1].caption, '這句不要當說明')
  assert.equal(vm.draft, '', '字跟著圖送出，輸入框清空')
  await w.answer(1, { ok: true })
  vm.draft = '原本的字'
  vm.annot = { blob, name: 'paste.png', busy: false, msg: '' }
  await vm.annotDone({ blob, caption: '改過的說明' })
  await waitFor(() => w.calls.length === 3, { what: '改過說明後圖發出去' })
  assert.equal(w.calls[2].caption, '改過的說明')
  assert.equal(vm.draft, '', '送改過的說明，輸入框清空')
  await w.answer(2, { ok: true })
})
