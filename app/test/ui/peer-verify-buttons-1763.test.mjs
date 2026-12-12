import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnPeerVerify } from '../../ui/parts/known-peers.mjs'
import { mountComponent } from '../helpers/render.mjs'

const TEXTS = { methodBody: '選方法說明', scanButton: '用相機掃', scanFallback: '改用選的', cancel: '取消選擇', noneOption: '都不一樣' }
const SHOW = { wait: '等電腦顯示', waitNote: '等待說明', cancel: '取消顯示', shown: '電腦已顯示', noReplyHead: '沒有回應', noReplyBody: '請再試', retry: '重試一次', pcCancelled: '電腦取消了', old: '電腦版本太舊', ok: '知道了' }

const mount = (vp, fs) => mountComponent(AsnPeerVerify, { vp: { cur: { node: 'Q' }, busy: false, ...vp }, fs: { phase: 'idle', note: '', ...fs }, title: '確認這台', body: '四選一說明', texts: TEXTS, showTexts: SHOW })

const press = async (m, label) => {
  const btn = m.findByText(label)
  assert.ok(btn, `找不到按鈕 ${label}`)
  m.clearEmitted()
  await m.trigger(btn, 'click')
  return m.emitted()
}

const labels = m => m.findAll('button').map(b => b.textContent.trim())

test('1763-9 選方法浮層：三顆按鈕與點背景各送出原本的事件，點面板本身不送', async () => {
  const m = mount({ method: true, sheet: false }, { phase: 'idle' })
  try {
    assert.deepEqual(labels(m), ['用相機掃', '改用選的', '取消選擇'])
    assert.deepEqual(await press(m, '用相機掃'), [['fp-start']])
    assert.deepEqual(await press(m, '改用選的'), [['pick-instead']])
    assert.deepEqual(await press(m, '取消選擇'), [['method-close']])
    m.clearEmitted()
    await m.trigger(m.find('.m-ops-panel'), 'click')
    assert.deepEqual(m.emitted(), [])
    await m.trigger(m.find('.m-ops'), 'click')
    assert.deepEqual(m.emitted(), [['method-close']])
  } finally { m.unmount() }
})

test('1763-9 選方法浮層：處理中三顆都不能按，按了不送事件', async () => {
  const m = mount({ method: true, sheet: false, busy: true }, { phase: 'idle' })
  try {
    for (const l of ['用相機掃', '改用選的', '取消選擇']) {
      assert.equal(m.findByText(l).disabled, true, `${l} 處理中要停用`)
      assert.deepEqual(await press(m, l), [])
    }
  } finally { m.unmount() }
})

test('1763-9 請電腦顯示：等待中只有取消，送 fp-end，處理中也能取消', async () => {
  for (const busy of [false, true]) {
    const m = mount({ method: true, sheet: false, busy }, { phase: 'wait', note: '稍候' })
    try {
      assert.deepEqual(labels(m), ['取消顯示'])
      assert.ok(m.find('.m-fps.m-fps-wait'))
      assert.deepEqual(await press(m, '取消顯示'), [['fp-end']])
      m.clearEmitted()
      await m.trigger(m.find('.m-ops'), 'click')
      assert.deepEqual(m.emitted(), [])
    } finally { m.unmount() }
  }
})

test('1763-9 請電腦顯示：已顯示時掃碼送 fp-scan、取消送 fp-end，處理中兩顆都停用', async () => {
  const m = mount({ method: true, sheet: false }, { phase: 'shown' })
  try {
    assert.deepEqual(labels(m), ['用相機掃', '取消顯示'])
    assert.deepEqual(await press(m, '用相機掃'), [['fp-scan']])
    assert.deepEqual(await press(m, '取消顯示'), [['fp-end']])
  } finally { m.unmount() }
  const b = mount({ method: true, sheet: false, busy: true }, { phase: 'shown' })
  try {
    for (const l of ['用相機掃', '取消顯示']) {
      assert.equal(b.findByText(l).disabled, true, `${l} 處理中要停用`)
      assert.deepEqual(await press(b, l), [])
    }
  } finally { b.unmount() }
})

test('1763-9 請電腦顯示：無回應時重試送 fp-retry、取消送 fp-end', async () => {
  const m = mount({ method: true, sheet: false }, { phase: 'noreply' })
  try {
    assert.deepEqual(labels(m), ['重試一次', '取消顯示'])
    assert.deepEqual(await press(m, '重試一次'), [['fp-retry']])
    assert.deepEqual(await press(m, '取消顯示'), [['fp-end']])
  } finally { m.unmount() }
})

test('1763-9 請電腦顯示：電腦取消或版本太舊時，「知道了」送 fp-end', async () => {
  for (const [phase, msg] of [['pc_cancelled', '電腦取消了'], ['old', '電腦版本太舊']]) {
    const m = mount({ method: true, sheet: false }, { phase })
    try {
      assert.ok(m.find('.m-fps-msg').textContent.includes(msg))
      assert.deepEqual(labels(m), ['知道了'])
      assert.deepEqual(await press(m, '知道了'), [['fp-end']])
    } finally { m.unmount() }
  }
})

test('1763-9 四選一：選第幾項送 choose 與序號、都不一樣送 -1、取消與點背景送 sheet-close', async () => {
  const m = mount({ sheet: true, ch: { options: ['甲', '乙', '丙'] } }, { phase: 'idle' })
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
  const b = mount({ sheet: true, busy: true, ch: { options: ['甲'] } }, { phase: 'idle' })
  try {
    for (const l of ['甲', '都不一樣', '取消選擇']) {
      assert.equal(b.findByText(l).disabled, true, `${l} 處理中要停用`)
      assert.deepEqual(await press(b, l), [])
    }
  } finally { b.unmount() }
})
