import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { pullDown, waitSettle } from '../helpers/sheet-pull.mjs'
import { PartnerOpDialog } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OP_POLL_MS } from '../../ui/lib/partner/partner-ops.mjs'
import { OP_STEP } from '../../ui/lib/mobile/mobile-ops.mjs'

const friend = { id: 'H/小文', partnerId: 'p_00000000000000000001', node: 'H', device: '家用機', agent: '小文', nick: '小文', engine: 'claude', status: 'online' }
const answer = { partnerOp: async () => ({ id: 'OP1' }), partnerOps: async () => ({ ops: [{ id: 'OP1', status: 'ok', result: { pid: 7, model: 'opus' } }] }) }
const broken = { partnerOp: async () => { throw new Error('partner_op HTTP 500 internal') }, partnerOps: async () => ({ ops: [] }) }
const settle = async m => { for (let i = 0; i < 10; i++) { await new Promise(done => setImmediate(done)); await m.nextTick() } }
const drawer = m => m.document.body.querySelector('.m-ops.sheet > .m-ops-panel')
const popup = m => m.document.body.querySelector('.dlg-back > .dlg')

test('#9218 手機的詳情是抽屜：有標題、列得出詳情、點外面與「關閉」都收得掉', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const m = mountComponent(PartnerOpDialog, { friend, op: 'info', api: answer, layout: 'stack' })
  try {
    await settle(m)
    t.mock.timers.tick(OP_POLL_MS)
    await settle(m)
    assert.ok(drawer(m), '詳情要在抽屜裡')
    assertNoEl(m.document.body, '.dlg-back', '不能同時有跳出框')
    assert.equal(drawer(m).querySelector('h2.m-ops-h').textContent, '小文 的詳情')
    assert.deepEqual([...drawer(m).querySelectorAll('.op-rows dt')].map(e => e.textContent), ['PID', '模型'])
    await m.trigger(m.document.body.querySelector('.m-ops.sheet'), 'click')
    await m.trigger([...drawer(m).querySelectorAll('.partner-actions button')].at(-1), 'click')
    assert.equal(m.emitted('close').length, 2)
  } finally { m.unmount() }
})

test('#9218 手機的詳情查不到：原因和「重試」都在抽屜裡', async () => {
  const m = mountComponent(PartnerOpDialog, { friend, op: 'info', api: broken, layout: 'stack' })
  try {
    await settle(m)
    assert.match(drawer(m).querySelector('.asn-status.k-fail').textContent, /沒有成功/)
    assert.deepEqual([...drawer(m).querySelectorAll('.partner-actions button')].map(b => b.textContent.trim()), ['重試', '關閉'])
  } finally { m.unmount() }
})

const PHONE_OPS = Object.keys(OP_STEP).filter(op => op !== 'remove')

test('#9218 夥伴選單的每一個框：窄版都是抽屜、標題只有一個；電腦都是跳出框', () => {
  assert.ok(['info', 'rename', 'close', 'handover', 'model', 'restart'].every(op => PHONE_OPS.includes(op)))
  for (const op of PHONE_OPS) for (const layout of ['stack', 'split', undefined]) {
    const m = mountComponent(PartnerOpDialog, { friend, op, api: broken, ...(layout ? { layout } : {}) })
    const at = `${op}／${layout ?? '沒給'}`
    try {
      const [want, other] = layout === 'stack' ? [drawer(m), '.dlg-back'] : [popup(m), '.m-ops']
      assert.ok(want, `${at}：框的樣子不對`)
      assertNoEl(m.document.body, other, at)
      assert.equal(want.querySelectorAll('h2, h3').length, 1, `${at}：標題只有一個`)
      assert.ok(want.querySelector(layout === 'stack' ? 'h2.m-ops-h' : 'h3').textContent.trim())
    } finally { m.unmount() }
  }
})

test('#9218 抽屜裡打到一半：點外面、往下拉都不會收掉，按「取消」才收；還沒打字就照常收', async () => {
  for (const { op, field, value } of [{ op: 'rename', field: '.set-input', value: '小文二' }, { op: 'handover', field: 'textarea', value: '先看交接檔' }]) {
    const m = mountComponent(PartnerOpDialog, { friend, op, api: {}, layout: 'stack' })
    const closes = () => (m.emitted('close') ?? []).length
    const tapOutside = () => m.trigger(m.document.body.querySelector('.m-ops.sheet'), 'click')
    try {
      await tapOutside()
      assert.equal(closes(), 1, `${op}：還沒打字，點外面收得掉`)
      const el = drawer(m).querySelector(field)
      el.value = value
      await m.trigger(el, 'input')
      await tapOutside()
      await pullDown(m)
      await waitSettle()
      assert.equal(closes(), 1, `${op}：打了字，點外面和往下拉都不收`)
      assert.equal(drawer(m).querySelector(field).value, value, `${op}：打的字還在`)
      await m.trigger(drawer(m).querySelector('.partner-actions button'), 'click')
      assert.equal(closes(), 2, `${op}：按取消收掉`)
    } finally { m.unmount() }
  }
})

test('#9218 抽屜裡送出之後停在結果畫面：點外面照常收；電腦的跳出框打了字，點外面也照舊收', async () => {
  const window = { id: 'H/g', node: 'H', agent: 'gemini #304（前景）', nick: 'gemini #304（前景）', engine: 'gemini', entryKind: 'process', status: 'online' }
  const m = mountComponent(PartnerOpDialog, { friend: window, op: 'handover', selfNode: 'H', api: { selfWindowRegister: async () => ({ name: '小文二' }) }, layout: 'stack' })
  try {
    const el = drawer(m).querySelector('.set-input')
    el.value = '小文二'
    await m.trigger(el, 'input')
    await m.trigger(el, 'keydown', { key: 'Enter' })
    await settle(m)
    assertNoEl(drawer(m), '.set-input', '已經換成結果畫面')
    await m.trigger(m.document.body.querySelector('.m-ops.sheet'), 'click')
    assert.equal(m.emitted('close')?.length, 1)
  } finally { m.unmount() }
  const d = mountComponent(PartnerOpDialog, { friend, op: 'rename', api: {}, layout: 'split' })
  try {
    const el = popup(d).querySelector('.set-input')
    el.value = '小文二'
    await d.trigger(el, 'input')
    await d.trigger(d.document.body.querySelector('.dlg-back'), 'mousedown')
    assert.equal(d.emitted('close')?.length, 1)
  } finally { d.unmount() }
})

test('#9218 接線：名單頁窄到只剩一欄才用抽屜，返回鍵收得掉', () => {
  const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
  assert.match(read('pages/list/list.html'), /<partner-op-dialog v-if="opDlg\.open" [^>]*:layout="paneOnly \? 'stack' : 'split'"/)
  assert.match(read('pages/list/list.js'), /bindNarrowBoxBack\('partner-op', \{ state: opDlg, hide: closeOpDlg \}/)
})
