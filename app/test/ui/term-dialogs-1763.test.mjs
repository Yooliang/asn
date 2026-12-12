import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnTermPrompt, AsnTermSendConfirm } from '../../ui/parts/term-dialogs.mjs'

const prompt = (options = [{ n: 1, label: '允許' }, { n: 2, label: '不允許' }]) => ({ row: { id: 't1', title: '資料清洗', folder: 'proj' }, pv: { title: '要執行這個指令嗎？', text: 'npm test', options } })
const idle = { selected: 0, busy: false, error: '', note: '' }
const openPrompt = (st = {}, p = prompt()) => mountComponent(AsnTermPrompt, { prompt: p, st: { ...idle, ...st }, will: '將選擇 1' })
const sendView = { title: '要替你把這段文字送進終端嗎？', target: '資料清洗・proj', text: '繼續', note: '送完後會再按一次 Enter。' }
const openSend = (st = {}) => mountComponent(AsnTermSendConfirm, { view: sendView, st: { busy: false, phone: false, ...st } })

const box = m => m.document.body.querySelector('.dlg-back > .dlg')
const buttons = m => [...box(m).querySelectorAll('.asn-actions button')]
const labels = m => buttons(m).map(b => b.textContent.trim())
const press = async (m, el) => {
  m.clearEmitted()
  await m.trigger(el, 'click')
}
const cross = m => ['✕', () => m.trigger(box(m).querySelector('.dlg-x'), 'click')]
const esc = m => ['Esc', () => m.trigger(m.document.body, 'keydown', { key: 'Escape' })]
const outside = m => ['點框外', () => m.trigger(box(m).parentElement, 'mousedown')]
const closeWays = async (m, event, ways) => {
  for (const [name, fire] of ways) {
    m.clearEmitted()
    await fire()
    assert.equal(m.emitted(event).length, 1, `${name} 等同「${event}」`)
  }
}

test('#1763 R4a 清單頁掛的兩個標籤都有註冊元件', () => {
  const read = name => fs.readFileSync(new URL(`../../ui/pages/list/${name}`, import.meta.url), 'utf8')
  const html = read('list.html'), js = read('list.js')
  for (const [tag, component] of [['asn-term-prompt', 'AsnTermPrompt'], ['asn-term-send-confirm', 'AsnTermSendConfirm']]) {
    assert.ok(html.includes(`<${tag} `), `${tag} 有掛上`)
    assert.ok(js.includes(`app.component('${tag}', ${component})`), `${tag} 有註冊`)
  }
})

test('#1763 R4a 終端提問框走共用外殼與共用按鈕：沒選之前不能送出，選項與兩顆鈕各發各的事件', async () => {
  const m = openPrompt()
  try {
    assert.equal(box(m).getAttribute('aria-label'), '要執行這個指令嗎？')
    assert.deepEqual(labels(m), ['我自己在視窗裡處理', '送出'])
    assert.ok(buttons(m).every(b => b.classList.contains('asn-btn') && !b.classList.contains('aero-btn')))
    assert.equal(buttons(m)[1].disabled, true)
    assert.ok(!box(m).textContent.includes('將選擇'))
    await press(m, box(m).querySelectorAll('.term-opt')[1])
    assert.deepEqual(m.emitted('pick'), [[2]])
    await press(m, buttons(m)[0])
    assert.equal(m.emitted('dismiss').length, 1)
    assert.equal(m.emitted('confirm').length, 0)
  } finally { m.unmount() }
})

test('#1763 R4a 終端提問框：選好後按「送出」不帶參數；送出中鎖住', async () => {
  const m = openPrompt({ selected: 1 })
  try {
    assert.ok(box(m).querySelector('.asn-note').textContent.includes('將選擇 1'))
    await press(m, buttons(m)[1])
    assert.deepEqual(m.emitted('confirm'), [[]])
  } finally { m.unmount() }
  const busy = openPrompt({ selected: 1, busy: true })
  try {
    assert.equal(buttons(busy)[1].textContent.trim(), '送出中…')
    assert.equal(buttons(busy)[1].disabled, true)
  } finally { busy.unmount() }
})

test('#1763 R4a 終端提問框的訊息走固定元件：看不出選項是提示、送出結果與失敗是狀態行', async () => {
  const none = openPrompt({}, prompt([]))
  try { assert.ok(box(none).querySelector('.asn-note').textContent.includes('看不出選項')) } finally { none.unmount() }
  const m = openPrompt({ note: '已送出 1', error: '沒有送出' })
  try {
    assert.equal(box(m).querySelector('.asn-status.k-ok').textContent.trim(), '已送出 1')
    assert.equal(box(m).querySelector('.asn-status.k-fail').textContent.trim(), '沒有送出')
    assert.equal(box(m).querySelectorAll('.partner-hint, .partner-err').length, 0)
  } finally { m.unmount() }
})

test('#1763 R4a 提問框：✕ 與 Esc 只等於「我自己在視窗裡處理」；自己跳出來的框點框外不關', async () => {
  const m = openPrompt({ selected: 1 })
  try {
    m.clearEmitted()
    await outside(m)[1]()
    assert.deepEqual(m.emitted(), [])
    await closeWays(m, 'dismiss', [cross(m), esc(m)])
    assert.equal(m.emitted('confirm').length, 0)
  } finally { m.unmount() }
})

test('#1763 R4a 提問框跳出來：焦點在框本身、不在任何鈕上，按 Enter、空白鍵什麼都不送', async () => {
  const m = openPrompt({ selected: 1 })
  try {
    assert.ok(m.document.activeElement === box(m), '焦點要在框本身')
    m.clearEmitted()
    for (const key of ['Enter', ' ']) await m.trigger(m.document.activeElement, 'keydown', { key })
    assert.deepEqual(m.emitted(), [])
  } finally { m.unmount() }
  const read = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(read, /<asn-term-prompt [^>]*:key="termPrompt\.key"/)
})

test('#1763 R4a 送字確認框：取消在左、確認送出在右，三顆各發各的事件', async () => {
  const m = openSend()
  try {
    assert.deepEqual(labels(m), ['取消', '改用手機確認', '確認送出'])
    assert.ok(buttons(m)[2].classList.contains('lv-primary'))
    assert.ok(box(m).querySelector('.asn-note').textContent.includes('Enter'))
    for (const [i, event] of [[0, 'back'], [1, 'phone'], [2, 'send']]) {
      await press(m, buttons(m)[i])
      assert.equal(m.emitted(event).length, 1, event)
    }
    await closeWays(m, 'back', [cross(m), esc(m), outside(m)])
    assert.equal(m.emitted('send').length, 0)
  } finally { m.unmount() }
})

test('#1763 R4a 送字確認框：送出中與等手機確認時該鎖的鎖住，「取消」一直能按', async () => {
  const busy = openSend({ busy: true })
  try {
    assert.deepEqual(buttons(busy).map(b => b.disabled), [false, true, true])
    assert.equal(labels(busy)[2], '送出中…')
  } finally { busy.unmount() }
  const phone = openSend({ phone: true })
  try {
    assert.deepEqual(buttons(phone).map(b => b.disabled), [false, true, false])
    assert.equal(labels(phone)[1], '已傳到手機，等你確認')
  } finally { phone.unmount() }
})
