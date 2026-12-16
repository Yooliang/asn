import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'

let GroupSheet, ConfirmCards
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet, ConfirmCards } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const inBody = m => ({ ...m, find: sel => m.find(sel, m.document.body), findAll: sel => m.findAll(sel, m.document.body) })
const btnByText = (m, text) => m.findAll('button').find(b => b.textContent.trim() === text)

test('#2105 群組對話框按鈕走共用 AsnButton：取消次要、建立主要，沒有 gs-btn', async () => {
  const calls = []
  const flow = {
    state: { view: 'create', name: '財務小組', choices: [], picks: [], busy: false, note: '', error: '' },
    close: () => calls.push('close'),
    createProblem: () => '',
    submitCreate: () => calls.push('create'),
  }
  const m = inBody(mountComponent(GroupSheet, { flow }))
  try {
    await m.nextTick()
    assert.equal(m.findAll('.gs-btn').length, 0, '舊 gs-btn 不再出現')
    const cancel = btnByText(m, '取消'), create = btnByText(m, '建立')
    assert.ok(cancel.classList.contains('asn-btn') && cancel.classList.contains('lv-secondary'), '取消是次要共用按鈕')
    assert.ok(create.classList.contains('asn-btn') && create.classList.contains('lv-primary'), '建立是主要共用按鈕')
    await m.trigger(create, 'click')
    await m.trigger(cancel, 'click')
    assert.deepEqual(calls, ['create', 'close'], '點擊照舊接到 flow')
  } finally { m.unmount() }
})

test('#2105 待主持人確認卡片按鈕走共用 AsnButton：拒絕次要、同意主要，按了照舊送 decide', async () => {
  const cards = [{ id: 'c1', kindLabel: '邀請', status: 'pending', statusText: '待確認', summary: '邀請別人', requester: '財務', canDecide: true }]
  const m = mountComponent(ConfirmCards, { cards, busy: false })
  try {
    await m.nextTick()
    assert.equal(m.findAll('.gs-btn').length, 0, '舊 gs-btn 不再出現')
    const no = btnByText(m, '拒絕'), yes = btnByText(m, '同意')
    assert.ok(no.classList.contains('lv-secondary'), '拒絕是次要共用按鈕')
    assert.ok(yes.classList.contains('lv-primary'), '同意是主要共用按鈕')
    await m.trigger(yes, 'click')
    await m.trigger(no, 'click')
    assert.deepEqual(m.emitted('decide'), [['c1', true], ['c1', false]])
  } finally { m.unmount() }
})
