import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TEXT as KNOWN, createForgetConfirm, isForgottenDevice, normalizeView } from '../../ui/lib/device/known-peers.mjs'
import { FP_MARK_TEXT, deskFpMark, phoneFpMark } from '../../ui/lib/device/fp-mark.mjs'
import { makeKnownPeers, normalizeList } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { makeKnownDeviceApi } from '../../ui/lib/core/tauri.mjs'

const SIGNED = { node: 'pc', name: '工作機', signed: true, confirmed: true, first_seen_ms: 1 }
const CHALLENGE = 'a'.repeat(64)

test('#4072 帶本人證明的對象：兩份清單都不放指紋，圖示改寫同一個帳號', () => {
  const desk = normalizeView({ peers: [SIGNED] }).peers[0]
  const phone = normalizeList({ peers: [{ ...SIGNED, fp: '0123456789abcdef' }] })[0]
  assert.deepEqual([desk.signed, desk.fingerprint, phone.signed, phone.fpShow], [true, '', true, ''])
  assert.deepEqual(phoneFpMark(phone), { kind: 'confirmed', label: FP_MARK_TEXT.signed })
  assert.deepEqual(deskFpMark(desk, ''), { kind: 'remembered', label: FP_MARK_TEXT.signed })
})

test('#4072 忘記帶本人證明的對象：確認句講之後不會自動認回、不提指紋', () => {
  const box = { value: null }
  createForgetConfirm({ box, forget: () => {} }).ask(normalizeView({ peers: [SIGNED] }).peers.map(p => ({ ...p, id: p.node }))[0])
  assert.equal(box.value.text, KNOWN.forgetSignedConfirm('工作機'))
  assert.ok(box.value.text.includes(KNOWN.restore) && !box.value.text.includes('指紋'), box.value.text)
})

test('#4072 只有忘記過、現在沒有紀錄的別台設備才出「重新記住」', () => {
  const view = normalizeView({ peers: [], forgotten: ['pc', 7, ''] })
  assert.deepEqual(view.forgotten, ['pc'])
  assert.equal(normalizeView({ peers: [] }).forgotten, undefined)
  assert.equal(isForgottenDevice({ key: 'pc' }, null, view.forgotten), true)
  for (const [dev, record] of [[{ key: 'pc', self: true }, null], [{ key: 'pc' }, {}], [{ key: 'other' }, null], [null, null]]) {
    assert.equal(isForgottenDevice(dev, record, view.forgotten), false)
  }
})

test('#4072 手機重新記住：先要憑證、過本人確認才叫 android_known_restore；取消就不送', async () => {
  for (const [answer, want, sent] of [['ok', 'done', ['android_known_token', 'android_known_restore']], ['cancel', 'cancel', ['android_known_token']]]) {
    const calls = []
    const peers = makeKnownPeers({ confirm: async () => answer, invoke: async (cmd, args) => { calls.push([cmd, args]); return cmd === 'android_known_token' ? CHALLENGE : true } })
    assert.equal(await peers.restore('pc'), want)
    assert.deepEqual(calls.map(c => c[0]), sent)
    assert.equal(calls[0][1].action, 'restore')
  }
})

test('#4072 清單帶回忘記過的節點；電腦的重新記住叫 device_known_restore', async () => {
  let forgotten = null
  const peers = makeKnownPeers({ invoke: async () => ({ peers: [SIGNED], forgotten: ['old'] }) })
  assert.equal((await peers.list(f => { forgotten = f })).length, 1)
  assert.deepEqual(forgotten, ['old'])
  const calls = []
  await makeKnownDeviceApi(async (cmd, args) => { calls.push([cmd, args]) }).restore('old')
  assert.deepEqual(calls, [['device_known_restore', { node: 'old' }]])
})
