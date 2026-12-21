import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnPeerVerify } from '../../ui/parts/known-peers.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'

const TEXTS = { cancel: '取消選擇', noneOption: '都不一樣' }

const mount = vp => scopeToBody(mountComponent(AsnPeerVerify, { vp: { cur: { node: 'Q' }, busy: false, ...vp }, title: '確認這台', body: '四選一說明', texts: TEXTS }))

const press = async (m, label) => {
  const btn = m.findByText(label)
  assert.ok(btn, `找不到按鈕 ${label}`)
  m.clearEmitted()
  await m.trigger(btn, 'click')
  return m.emitted()
}

const labels = m => m.findAll('button').map(b => b.textContent.trim())

test('1763-9 四選一：選第幾項送 choose 與序號、都不一樣送 -1、取消與點背景送 sheet-close', async () => {
  const m = mount({ sheet: true, ch: { options: ['甲', '乙', '丙'] } })
  try {
    assert.deepEqual(labels(m), ['甲', '乙', '丙', '都不一樣', '取消選擇'])
    assert.deepEqual(await press(m, '甲'), [['choose', 0]])
    assert.deepEqual(await press(m, '丙'), [['choose', 2]])
    assert.deepEqual(await press(m, '都不一樣'), [['choose', -1]])
    assert.deepEqual(await press(m, '取消選擇'), [['sheet-close']])
    m.clearEmitted()
    await m.trigger(m.find('.m-ops-panel'), 'click')
    assert.deepEqual(m.emitted(), [])
    await m.trigger(m.find('.m-ops'), 'click')
    assert.deepEqual(m.emitted(), [['sheet-close']])
  } finally { m.unmount() }
  const b = mount({ sheet: true, busy: true, ch: { options: ['甲'] } })
  try {
    for (const l of ['甲', '都不一樣', '取消選擇']) {
      assert.equal(b.findByText(l).disabled, true, `${l} 處理中要停用`)
      assert.deepEqual(await press(b, l), [])
    }
  } finally { b.unmount() }
})

test('#3186 h3：還沒出題前浮層是空的，沒有掃碼或請電腦跳 QR Code 的入口', async () => {
  const m = mount({ sheet: false, ch: null })
  try {
    assert.deepEqual(labels(m), [])
    assertNoEl(m, '.m-ops')
  } finally { m.unmount() }
})

test('#2105 指紋浮層的錯誤行：紅字失敗樣式、role=alert，沒有錯誤就不出', () => {
  const m = mount({ sheet: true, error: '指紋不符', ch: { options: ['甲'] } })
  try {
    assert.equal(m.find('.asn-status.k-fail[role="alert"]')?.textContent.trim(), '指紋不符')
  } finally { m.unmount() }
  const ok = mount({ sheet: true, ch: { options: ['甲'] } })
  try {
    assertNoEl(ok, '.asn-status')
  } finally { ok.unmount() }
})
