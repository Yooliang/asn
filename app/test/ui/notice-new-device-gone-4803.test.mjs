import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { noticeGoRows, noticeRows } from '../../ui/lib/notice/notice.mjs'
import { createReplaceFlow, newDevicePendingOf, newReplaceState } from '../../ui/lib/device/device-replace.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')
const src = f => fs.readFileSync(path.join(UI, f), 'utf8')
const T = 1_700_000_000_000
const log = [{ k: 'them', t: T, id: 'nd', kind: 'notice:new_device', node: 'DGX0', text: '有一台新的電腦連上了：dgx0。\n它是用來取代舊設備的話，到設定 → 設備處理。' }]
const rowsOf = (devices, state) => noticeGoRows(log, { now: T + 1000, newDevicePending: (node, since) => newDevicePendingOf(devices, state, node, since) })

test('#4803 新設備通知帶寄件節點，舊通知也對得到那台', () => {
  assert.equal(noticeRows(log)[0].node, 'DGX0')
  assert.equal(rowsOf([{ key: 'DGX0', removed: false }], { raw: { cards: [{ node: 'DGX0' }] }, rawAt: T + 1 }).length, 1)
})

test('#4803 那台已移除或已處理（卡片讀到、那台不在卡上）就不列待處理', () => {
  assert.deepEqual(rowsOf([{ key: 'DGX0', removed: true }], null), [])
  assert.deepEqual(rowsOf([{ key: 'DGX0', removed: false }], { raw: { cards: [] }, rawAt: T + 1 }), [])
  assert.deepEqual(rowsOf([], { raw: { cards: [{ node: 'OTHER' }] }, rawAt: T + 1 }), [])
})

test('#4803 不知道時照列：卡片沒讀到、卡片是通知之前讀的、通知沒帶節點', () => {
  assert.equal(rowsOf([{ key: 'DGX0', removed: false }], newReplaceState()).length, 1)
  assert.equal(rowsOf([{ key: 'DGX0', removed: false }], { raw: { cards: [] }, rawAt: T - 1 }).length, 1)
  const noNode = [{ ...log[0], node: undefined }]
  assert.equal(noticeGoRows(noNode, { now: T + 1000, newDevicePending: () => false }).length, 1)
  assert.equal(newDevicePendingOf([], null, ''), undefined)
})

test('#4803 取代卡片讀成功才記讀取時間，處理完重讀後那列消失', async () => {
  const state = newReplaceState()
  let cards = [{ node: 'DGX0', name: 'dgx0', platform: 'linux', candidates: [{ node: 'OLD', name: '舊機' }] }]
  const flow = createReplaceFlow({ state, now: () => T + 5000, api: { candidates: async () => ({ cards }), replace: async () => ({}), dismiss: async () => { cards = []; return { ok: true } } } })
  await flow.load()
  assert.equal(state.rawAt, T + 5000)
  assert.equal(rowsOf([{ key: 'DGX0', removed: false }], state).length, 1)
  await flow.dismiss('DGX0')
  assert.deepEqual(rowsOf([{ key: 'DGX0', removed: false }], state), [])
})

test('#4803 接線：電腦窄版與手機都把設備清單與取代卡片狀態交給判斷，進通知頁補讀卡片', () => {
  assert.match(src('parts/notice-page.mjs'), /newDevicePending: \(node, since\) => newDevicePendingOf\(devices\.value, replaceState, node, since\)/)
  assert.match(src('pages/list/list.js'), /replaceState: replaceSt, refreshReplace: \(\) => replacePace\.wake\(\)/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /newDevicePendingOf\(acctAllDevs\.value, replaceSt, node, since\)/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /if \(t === 'notice'\) void replaceFlow\.load\(\)/)
})
