import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { AsnTermAdopt, AsnTermList, AsnTermPaneAsk, AsnTermPrompt, AsnTermSendBody, AsnTermSendConfirm, AsnTermSendForm, AsnTermUnlock } from '../../ui/parts/term-dialogs.mjs'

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
    assert.deepEqual(labels(m), ['我自己在終端裡處理', '送出'])
    assert.ok(buttons(m).every(b => b.classList.contains('asn-btn') && !b.classList.contains('aero-btn')))
    assert.equal(buttons(m)[1].disabled, true)
    assert.ok(!box(m).textContent.includes('將選擇'))
    await press(m, box(m).querySelectorAll('.opt-row-btn')[1])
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

test('#1763 R4a 提問框：✕ 與 Esc 只等於「我自己在終端裡處理」；自己跳出來的框點框外不關', async () => {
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

const termRow = (over = {}) => ({ id: '4', title: 'grok #4', folder: 'proj', tone: 'ok', stateLabel: '閒置', held: '', adopted: false, answerUnlocked: false, sendUnlocked: false, ...over })
const sendState = (over = {}) => ({ id: '', text: '', enter: true, note: '', error: '', busy: false, ...over })
const adoptState = (over = {}) => ({ open: false, loading: false, rows: [], note: '', error: '', busy: '', unlockAsk: null, ...over })
const openList = ({ rows = [termRow()], send = sendState(), draft = { ok: false, reason: '' }, adopt = {} } = {}) =>
  mountComponent(AsnTermList, { terms: { rows }, send, draft, adopt: adoptState(adopt) })
const candidate = (over = {}) => ({ key: '1:3', profile: 'grok', folder: 'proj', title: 'my grok', authorized: true, canAdopt: true, adopted: false, note: '', ...over })
const openAdopt = (over = {}) => mountComponent(AsnTermAdopt, { adopt: adoptState({ open: true, ...over }) })
const unlockAsk = { id: '4', kind: 'send', title: 'grok #4', text: '允許 ASN 在你按下「確認送出」後，替你把文字送進這個終端？' }
const openUnlock = (busy = false) => mountComponent(AsnTermUnlock, { ask: unlockAsk, busy })

const own = m => [...box(m).querySelectorAll('button:not(.dlg-x)')]
const withLabel =(m, label) => own(m).find(b => b.textContent.trim() === label)
const clickLabel = async (m, label) => press(m, withLabel(m, label))
const notes = m => [...box(m).querySelectorAll('.asn-note')].map(e => e.textContent.trim())
const statuses = (m, kind) => [...box(m).querySelectorAll(`.asn-status.k-${kind}`)].map(e => e.textContent.trim())

const body = m => m.document.body
const bodyButtons = m => [...body(m).querySelectorAll('button')]
const bodyLabels = m => bodyButtons(m).map(b => b.textContent.trim())
const byText = (m, label) => bodyButtons(m).find(b => b.textContent.trim() === label)
const paneRow = (over = {}) => ({ id: '4', adopted: false, answerUnlocked: false, prompt: { title: '要執行這個指令嗎？', text: 'npm test', options: [{ n: 1, label: '允許' }, { n: 2, label: '不允許' }] }, ...over })

test('#1763 R4d 終端分頁掛的三個標籤都有註冊元件，接上原本那幾支動作', () => {
  const read = name => fs.readFileSync(new URL(`../../ui/pages/list/${name}`, import.meta.url), 'utf8')
  const html = read('list.html'), js = read('list.js')
  const pane = html.slice(html.indexOf('<div class="pane term-pane"'), html.indexOf('<template v-for="k in PANEL_KINDS"'))
  const tag = name => pane.slice(pane.indexOf(`<${name} `), pane.indexOf(`</${name}>`))
  for (const [name, component, wires] of [
    ['asn-term-pane-ask', 'AsnTermPaneAsk', [':row="termPaneRow"', ':busy="terms.busy"', ':error="terms.error"', '@unlock="adoptUnlockAsk"', '@answer="termPaneAnswer"']],
    ['asn-term-send-body', 'AsnTermSendBody', [':view="termSendConfirmView"', ':st="termSend"', '@back="termSendBack"', '@phone="termSendPhone"', '@send="termSendConfirm"']],
    ['asn-term-send-form', 'AsnTermSendForm', [':send="termSend"', ':draft="termSendDraft"', ':rows="2"', ':locked="Boolean(termSendConfirmView)"', '@ask="termSendAsk"']],
  ]) {
    assert.ok(js.includes(`app.component('${name}', ${component})`), `${name} 有註冊`)
    for (const wire of wires) assert.ok(tag(name).includes(wire), `${name} ${wire}`)
  }
  assert.ok(!/aero-btn|partner-hint|partner-err/.test(pane), '終端分頁沒有舊按鈕與舊提示')
})

test('#1763 R4d 終端分頁的提問：按選項就是代答那一項；忙碌時鎖住；看不出選項與失敗各有固定元件', async () => {
  const m = mountComponent(AsnTermPaneAsk, { row: paneRow() })
  try {
    assert.equal(body(m).querySelector('.term-prompt-text').textContent, 'npm test')
    assert.deepEqual(bodyLabels(m), ['1. 允許', '2. 不允許'])
    assert.ok(bodyButtons(m).every(b => b.classList.contains('asn-btn') && !b.disabled))
    await press(m, byText(m, '2. 不允許'))
    assert.deepEqual([m.emitted('answer'), m.emitted('unlock').length], [[[2]], 0])
  } finally { m.unmount() }
  const busy = mountComponent(AsnTermPaneAsk, { row: paneRow(), busy: true, error: '沒送到，請稍後再試' })
  try {
    assert.ok(bodyButtons(busy).every(b => b.disabled))
    assert.equal(body(busy).querySelector('.asn-status.k-fail').textContent.trim(), '沒送到，請稍後再試')
  } finally { busy.unmount() }
  const none = mountComponent(AsnTermPaneAsk, { row: paneRow({ prompt: { title: '要繼續嗎？', text: '', options: [] } }) })
  try {
    assert.deepEqual(bodyLabels(none), [])
    assert.equal(body(none).querySelector('.asn-note').textContent.trim(), '這個提示看不出選項，請直接在終端裡處理。')
  } finally { none.unmount() }
})

test('#1763 R4d 接手來的窗格還沒允許代答：只有「允許…」，按了只開確認框、不代答', async () => {
  const row = paneRow({ adopted: true })
  const m = mountComponent(AsnTermPaneAsk, { row })
  try {
    assert.deepEqual(bodyLabels(m), ['允許…'])
    await press(m, byText(m, '允許…'))
    assert.deepEqual([m.emitted('unlock').map(([r, kind]) => [r.id, kind]), m.emitted('answer').length], [[['4', 'answer']], 0])
  } finally { m.unmount() }
  const allowed = mountComponent(AsnTermPaneAsk, { row: paneRow({ adopted: true, answerUnlocked: true }) })
  try { assert.deepEqual(bodyLabels(allowed), ['1. 允許', '2. 不允許']) } finally { allowed.unmount() }
})

test('#1763 R4d 分頁的確認送字：和對話框同一份內容，取消在左、確認送出在右', async () => {
  const view = { target: '資料清洗・proj', text: '繼續把剩下的做完'.repeat(12), note: '送完後會再按一次 Enter。' }
  const m = mountComponent(AsnTermSendBody, { view, st: { busy: false, phone: false } })
  try {
    assert.equal(body(m).querySelector('.term-prompt-text').textContent, view.text, '要送出去的字整段看得到')
    assert.deepEqual(bodyLabels(m), ['取消', '改用手機確認', '確認送出'])
    for (const [label, event] of [['取消', 'back'], ['改用手機確認', 'phone'], ['確認送出', 'send']]) {
      await press(m, byText(m, label))
      assert.equal(m.emitted(event).length, 1, label)
    }
  } finally { m.unmount() }
  const busy = mountComponent(AsnTermSendBody, { view, st: { busy: true, phone: true } })
  try { assert.deepEqual(bodyButtons(busy).map(b => b.disabled), [false, true, true]) } finally { busy.unmount() }
})

test('#1763 R4d 分頁的送字框：確認列開著時不能改字、也不能再送一次', async () => {
  const send = sendState({ id: '4', text: '繼續' }), draft = { ok: true, reason: '' }
  const open = mountComponent(AsnTermSendForm, { send, draft, rows: 2 })
  try {
    assert.equal(body(open).querySelector('textarea').getAttribute('rows'), '2')
    assert.equal(body(open).querySelector('textarea').disabled, false)
    await press(open, byText(open, '送出'))
    assert.equal(open.emitted('ask').length, 1)
  } finally { open.unmount() }
  const locked = mountComponent(AsnTermSendForm, { send, draft, rows: 2, locked: true })
  try { assert.deepEqual([body(locked).querySelector('textarea').disabled, byText(locked, '送出').disabled], [true, true]) } finally { locked.unmount() }
})

test('#1763 R4b 清單頁掛的三個標籤都有註冊元件，接上原本那幾支動作', () => {
  const read = name => fs.readFileSync(new URL(`../../ui/pages/list/${name}`, import.meta.url), 'utf8')
  const html = read('list.html'), js = read('list.js')
  const tag = name => html.slice(html.indexOf(`<${name} `), html.indexOf(`</${name}>`))
  for (const [name, component, wires] of [
    ['asn-term-list', 'AsnTermList', [':terms="terms"', ':send="termSend"', ':draft="termSendDraft"', ':adopt="adopt"', '@close="termsClose"', '@toggle="termSendOpen"', '@ask="termSendAsk"', '@unlock="adoptUnlockAsk"', '@release="adoptRelease"', '@scan="adoptLoad"']],
    ['asn-term-adopt', 'AsnTermAdopt', [':adopt="adopt"', '@close="adoptClose"', '@scan="adoptLoad"', '@adopt="adoptDo"', '@release="adoptRelease"']],
    ['asn-term-unlock', 'AsnTermUnlock', [':ask="adopt.unlockAsk"', ':busy="!!adopt.busy"', '@cancel="adoptUnlockCancel"', '@allow="adoptUnlockConfirm"']],
  ]) {
    assert.ok(js.includes(`app.component('${name}', ${component})`), `${name} 有註冊`)
    for (const wire of wires) assert.ok(tag(name).includes(wire), `${name} ${wire}`)
  }
})

test('#1763 R4b 終端清單：共用外殼與共用按鈕；接手過的列才有解鎖與解除，各鈕發各自的事件', async () => {
  const adopted = termRow({ id: '9', adopted: true })
  const m = openList({ rows: [termRow(), adopted] })
  try {
    assert.equal(box(m).getAttribute('aria-label'), '終端')
    assert.ok(own(m).every(b => b.classList.contains('asn-btn') && !b.classList.contains('aero-btn')))
    assert.deepEqual(own(m).map(b => b.textContent.trim()), ['送字…', '送字…', '允許 ASN 代答提問…', '允許 ASN 代送文字…', '解除接手', '接手既有視窗…', '關閉'])
    await press(m, own(m)[0])
    assert.equal(m.emitted('toggle')[0][0].id, '4')
    await clickLabel(m, '允許 ASN 代答提問…')
    assert.deepEqual(m.emitted('unlock').map(([r, kind]) => [r.id, kind]), [['9', 'answer']])
    await clickLabel(m, '允許 ASN 代送文字…')
    assert.deepEqual(m.emitted('unlock').map(([r, kind]) => [r.id, kind]), [['9', 'send']])
    await clickLabel(m, '解除接手')
    assert.equal(m.emitted('release')[0][0].id, '9')
    await clickLabel(m, '接手既有視窗…')
    assert.equal(m.emitted('scan').length, 1)
    await clickLabel(m, '關閉')
    assert.equal(m.emitted('close').length, 1)
    await closeWays(m, 'close', [cross(m), esc(m), outside(m)])
  } finally { m.unmount() }
  const done = openList({ rows: [termRow({ adopted: true, answerUnlocked: true, sendUnlocked: true })] })
  try {
    assert.deepEqual(statuses(done, 'ok'), ['已允許代答提問', '已允許代送文字'])
    assert.equal(withLabel(done, '允許 ASN 代送文字…'), undefined)
  } finally { done.unmount() }
  const busy = openList({ rows: [adopted], adopt: { busy: '9' } })
  try {
    for (const label of ['允許 ASN 代答提問…', '允許 ASN 代送文字…', '解除接手']) assert.equal(withLabel(busy, label).disabled, true, label)
  } finally { busy.unmount() }
})

test('#1763 R4b 終端清單的送字區：不能送時說原因、按不下去；能送時只發「ask」，打的字寫回同一份狀態', async () => {
  const blocked = openList({ send: sendState({ id: '4', text: '繼續' }), draft: { ok: false, reason: '終端在等你回答' } })
  try {
    assert.equal(withLabel(blocked, '收起').getAttribute('aria-expanded'), 'true')
    assert.deepEqual(notes(blocked), ['終端在等你回答'])
    assert.equal(withLabel(blocked, '送出').disabled, true)
  } finally { blocked.unmount() }
  const send = sendState({ id: '4' })
  const ready = openList({ send, draft: { ok: true, reason: '' } })
  try {
    const area = box(ready).querySelector('textarea')
    assert.equal(area.getAttribute('aria-label'), '要送進終端的文字')
    await ready.trigger(area, 'input', { value: '跑測試' })
    await ready.trigger(box(ready).querySelector('button[role="switch"][aria-label="送完後按 Enter"]'), 'click')
    assert.deepEqual([send.text, send.enter], ['跑測試', false])
    await clickLabel(ready, '送出')
    assert.equal(ready.emitted('ask').length, 1)
  } finally { ready.unmount() }
  const sending = openList({ send: sendState({ id: '4', busy: true }), draft: { ok: true, reason: '' } })
  try { assert.equal(withLabel(sending, '送出').disabled, true) } finally { sending.unmount() }
})

const realTermsClose = (send, terms) => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/ads-terms.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const withdraw = /function termSendWithdraw\(\) \{[\s\S]*?\n\}/.exec(src)[0]
  const close = /export (function termsClose\(\) \{[^}]*\})/.exec(src)[1]
  const api = { withdraw: async () => {} }
  return new Function('termSend', 'terms', 'termRemoteApi', 'termEntrySet', `${withdraw}\n${close}\nreturn termsClose`)(send, terms, api, () => {})
}

test('#1763 R4b 送字打到一半用 Esc、點框外、✕ 關掉終端清單：字不丟，重開還在', async () => {
  for (const way of [esc, outside, cross]) {
    const send = sendState({ id: '4' }), terms = { open: true }
    const draft = { ok: true, reason: '' }
    const first = openList({ send, draft })
    let name
    try {
      await first.trigger(box(first).querySelector('textarea'), 'input', { value: '打到一半的指令' })
      const [label, fire] = way(first)
      name = label
      first.clearEmitted()
      await fire()
      assert.equal(first.emitted('close').length, 1, `${name} 會要求關閉`)
      realTermsClose(send, terms)()
    } finally { first.unmount() }
    assert.deepEqual([terms.open, send.id, send.text], [false, '4', '打到一半的指令'], name)
    const again = openList({ send, draft })
    try { assert.equal(box(again).querySelector('textarea').value, '打到一半的指令', name) } finally { again.unmount() }
  }
})

test('#1763 R4b 終端清單的訊息走固定元件；清單空的時候有去路',() => {
  const m = openList({ rows: [termRow({ held: '已等你 6 分鐘' })], send: sendState({ id: '4', note: '已送出', error: '沒有送出' }), adopt: { note: '已解除接手', error: '接手失敗' } })
  try {
    assert.deepEqual(statuses(m, 'ok'), ['已送出', '已解除接手'])
    assert.deepEqual(statuses(m, 'fail'), ['沒有送出', '接手失敗'])
    assert.equal(box(m).querySelector('.term-held').textContent, '已等你 6 分鐘')
    assert.equal(box(m).querySelectorAll('.partner-hint, .partner-err').length, 0)
  } finally { m.unmount() }
  const empty = openList({ rows: [] })
  try {
    assert.ok(statuses(empty, 'empty')[0].includes('接手既有視窗…'))
    assert.ok(withLabel(empty, '接手既有視窗…'))
  } finally { empty.unmount() }
  const behind = openList({ rows: [], adopt: { open: true, error: '接手失敗' } })
  try { assert.deepEqual(statuses(behind, 'fail'), [], '接手框開著時，錯誤只在那一框') } finally { behind.unmount() }
})

test('#1763 R4b 接手候選框：不能接手的按不下去，接手、重掃、關閉各發各的事件', async () => {
  const rows = [candidate(), candidate({ key: '2:1', id: '9', adopted: true, canAdopt: false }), candidate({ key: '3:1', authorized: false, note: '版本不對，只能讀取' })]
  const m = openAdopt({ rows })
  try {
    assert.equal(box(m).getAttribute('aria-label'), '接手既有視窗')
    assert.ok(own(m).every(b => b.classList.contains('asn-btn') && !b.classList.contains('aero-btn')))
    assert.deepEqual(own(m).map(b => [b.textContent.trim(), b.disabled]), [['接手', false], ['解除接手', false], ['接手', false], ['重新掃描', false], ['關閉', false]])
    assert.ok(notes(m).includes('版本不對，只能讀取'))
    await press(m, own(m)[0])
    assert.equal(m.emitted('adopt')[0][0].key, '1:3')
    await clickLabel(m, '重新掃描')
    assert.equal(m.emitted('scan').length, 1)
    await clickLabel(m, '關閉')
    await closeWays(m, 'close', [cross(m), esc(m), outside(m)])
  } finally { m.unmount() }
})

test('#1763 R4b 接手候選框的掃描中、沒找到、接手中與結果都看得到', () => {
  const loading = openAdopt({ loading: true })
  try {
    assert.deepEqual(statuses(loading, 'busy'), ['掃描中…'])
    assert.equal(withLabel(loading, '重新掃描').disabled, true)
  } finally { loading.unmount() }
  const none = openAdopt()
  try { assert.ok(statuses(none, 'empty')[0].includes('沒有找到可以接手的窗格')) } finally { none.unmount() }
  const busy = openAdopt({ rows: [candidate()], busy: '1:3', note: '已接手 grok', error: '接手失敗' })
  try {
    assert.equal(own(busy)[0].textContent.trim(), '接手中…')
    assert.equal(own(busy)[0].disabled, true)
    assert.deepEqual([statuses(busy, 'ok'), statuses(busy, 'fail')], [['已接手 grok'], ['接手失敗']])
  } finally { busy.unmount() }
})

test('#1763 R4b 解鎖確認框：焦點不在鈕上、點框外不關；只有「允許」解鎖', async () => {
  const m = openUnlock()
  try {
    assert.equal(box(m).getAttribute('aria-label'), '允許 ASN 代送文字？')
    assert.ok(m.document.activeElement === box(m), '焦點要在框本身')
    assert.deepEqual(own(m).map(b => b.textContent.trim()), ['取消', '允許'])
    m.clearEmitted()
    await outside(m)[1]()
    for (const key of ['Enter', ' ']) await m.trigger(m.document.activeElement, 'keydown', { key })
    assert.deepEqual(m.emitted(), [])
    await closeWays(m, 'cancel', [cross(m), esc(m)])
    assert.equal(m.emitted('allow').length, 0)
    await clickLabel(m, '允許')
    assert.equal(m.emitted('allow').length, 1)
  } finally { m.unmount() }
  const busy = openUnlock(true)
  try { assert.equal(withLabel(busy, '允許').disabled, true) } finally { busy.unmount() }
})

test('#1763 R4b 清單上面疊著送字確認框按 Esc：只退回確認框，清單不關', async () => {
  const got = []
  let asking
  const m = mountComponent({
    setup() {
      const { ref, h } = globalThis.Vue
      asking = ref(false)
      return () => [
        h(AsnTermList, { terms: { rows: [termRow()] }, send: sendState({ id: '4' }), draft: { ok: true }, adopt: adoptState(), onClose: () => got.push('關清單') }),
        asking.value ? h(AsnTermSendConfirm, { view: sendView, st: { busy: false, phone: false }, onBack: () => got.push('退回確認') }) : null,
      ]
    },
  })
  try {
    asking.value = true
    await m.nextTick()
    await esc(m)[1]()
    assert.deepEqual(got, ['退回確認'])
  } finally { m.unmount() }
})

test('#1763 R4d 矮視窗貼長文：輸入區可以縮也可以捲，確認列的預覽框跟著變矮', () => {
  const css = fs.readFileSync(new URL('../../ui/parts/style-settings.css', import.meta.url), 'utf8')
  assert.match(css, /\.tp-compose\{[^}]*min-height:0;overflow-y:auto[^}]*\}/)
  assert.match(css, /\.asn-pane-box--confirm \.term-prompt-text\{max-height:clamp\(48px,calc\(100vh - 460px\),140px\)\}/)
})
