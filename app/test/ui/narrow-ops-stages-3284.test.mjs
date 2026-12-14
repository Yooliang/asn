import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { PartnerOpDialog } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OP_POLL_MS } from '../../ui/lib/partner/partner-ops.mjs'
import { fid, PID } from '../fake-relay.mjs'

const friend = { id: fid('H', '小文'), node: 'H', partnerId: PID('H', '小文'), agent: '小文', nick: '小文', status: 'online', engine: 'claude', device: '設備' }
const box = m => m.document.body.querySelector('.dlg-back > .dlg')
const buttons = m => [...box(m).querySelectorAll('.asn-actions button')]
const okButton = m => buttons(m).at(-1)

test('#3284 窄版改名階段：與手機抽屜同款輸入屬性，送出走 run 出口帶新名字', async () => {
  const m = mountComponent(PartnerOpDialog, { friend, op: 'rename', api: {} })
  try {
    assert.match(box(m).querySelector('p.asn-lead').textContent, /改成什麼名字/)
    const input = box(m).querySelector('input[aria-label="新名字"]')
    assert.ok(input, '改名階段要有新名字輸入框')
    assert.equal(input.getAttribute('autocomplete'), 'off')
    assert.equal(input.getAttribute('autocapitalize'), 'off')
    assert.equal(input.getAttribute('spellcheck'), 'false')
    input.value = '小文二號'
    await m.trigger(input, 'input')
    await m.trigger(okButton(m), 'click')
    assert.equal(m.emitted('run').length, 1)
    assert.equal(m.emitted('run')[0][0].op, 'rename')
    assert.equal(m.emitted('run')[0][0].input.newName, '小文二號')
    assert.equal(m.emitted('close').length, 1)
  } finally { m.unmount() }
})

test('#3284 窄版換班接手階段：說明條列、補充的話、送出走 run 出口帶 note', async () => {
  const m = mountComponent(PartnerOpDialog, { friend, op: 'handover', api: {} })
  try {
    assert.match(box(m).querySelector('p.asn-lead').textContent, /換班接手/)
    assert.ok(box(m).querySelectorAll('.model-points li').length >= 1, '換班階段要有說明條列')
    const note = box(m).querySelector('textarea[aria-label="補充的話"]')
    assert.ok(note, '換班階段要有補充的話輸入框')
    note.value = '先看交接檔'
    await m.trigger(note, 'input')
    assert.equal(okButton(m).textContent.trim(), '開始換手')
    await m.trigger(okButton(m), 'click')
    assert.equal(m.emitted('run').length, 1)
    assert.equal(m.emitted('run')[0][0].op, 'handover')
    assert.equal(m.emitted('run')[0][0].input.note, '先看交接檔')
    assert.equal(m.emitted('close').length, 1)
  } finally { m.unmount() }
})

test('#3284 窄版詳情階段：自動查詢、結果列出詳情列、可以關閉', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const api = {
    partnerOp: async () => ({ id: 'OP1' }),
    partnerOps: async () => ({ ops: [{ id: 'OP1', status: 'ok', result: { pid: 7, model: 'opus' } }] }),
  }
  const m = mountComponent(PartnerOpDialog, { friend, op: 'info', api })
  try {
    for (let i = 0; i < 10; i++) { await new Promise(done => setImmediate(done)); await m.nextTick() }
    assert.ok(box(m).querySelector('.asn-status.k-busy'), '詳情階段先顯示查詢中')
    t.mock.timers.tick(OP_POLL_MS)
    for (let i = 0; i < 10; i++) { await new Promise(done => setImmediate(done)); await m.nextTick() }
    const rows = [...box(m).querySelectorAll('.op-rows dt')].map(dt => dt.textContent.trim())
    assert.ok(rows.includes('PID'), `詳情列要有 PID，實際：${rows.join('、')}`)
    assert.ok(rows.includes('模型'), `詳情列要有模型，實際：${rows.join('、')}`)
    await m.trigger(okButton(m), 'click')
    assert.equal(m.emitted('close').length, 1)
  } finally { m.unmount() }
})
