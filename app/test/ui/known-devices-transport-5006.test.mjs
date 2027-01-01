import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, TRANSPORT_METHODS, transportsFor } from '../../ui/shells/transports.mjs'
import { makeDeskKnownDevices, makeKnownPeers, makePhoneKnownDevices, NO_LOCK_TEXT } from '../../ui/lib/mobile/mobile-known-peers.mjs'

const read = rel => fs.readFileSync(new URL(`../../ui/${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const FP = 'aabbccddeeff00112233445566778899'

function rig(replies, confirm) {
  const calls = []
  const invoke = async (cmd, args) => { calls.push(args === undefined ? [cmd] : [cmd, args]); return replies[cmd] }
  return { calls, desk: makeDeskKnownDevices(invoke), phone: makePhoneKnownDevices(makeKnownPeers({ invoke, confirm })) }
}

test('#5006 認得的電腦：電腦送 device_known_*，讀回來一律帶 forgotten', async () => {
  const { calls, desk } = rig({ device_known_list: { peers: [{ node: 'Q', name: '甲', fingerprint: FP, login_ok: true }] }, device_own_fingerprint: FP })
  const view = await desk.list()
  assert.deepEqual([view.forgotten, view.peers[0].node, view.peers[0].loginOk, view.peers[0].fingerprint], [[], 'Q', true, FP])
  await desk.forget('Q')
  await desk.restore('Z')
  assert.equal(await desk.ownFingerprint(), FP)
  assert.equal(desk.errorText(new Error('記住的設備紀錄壞了')), '記住的設備紀錄壞了，請告訴開發團隊。')
  assert.deepEqual(calls, [['device_known_list'], ['device_known_forget', { node: 'Q' }], ['device_known_restore', { node: 'Z' }], ['device_own_fingerprint']])
})

test('#5006 認得的電腦：手機讀回來的樣子跟電腦一樣，忘記與重新記住先過本人確認，按取消就不送', async () => {
  let answer = 'ok'
  const { calls, phone } = rig({ android_known_list: { peers: [{ node: 'Q', name: '甲', confirmed: true, fp: FP }], forgotten: ['Z'] }, android_known_token: 'C' }, async () => answer)
  const view = await phone.list()
  assert.deepEqual([view.forgotten, view.peers[0].node, view.peers[0].loginOk, view.peers[0].fingerprint], [['Z'], 'Q', false, ''])
  await phone.forget('Q')
  await phone.restore('Z')
  const sent = calls.map(c => c[0])
  assert.deepEqual(sent, ['android_known_list', 'android_known_token', 'android_known_forget', 'android_known_token', 'android_known_restore'])
  answer = 'cancel'
  calls.length = 0
  await phone.forget('Q')
  assert.deepEqual(calls.map(c => c[0]), ['android_known_token'], '只要到確認用的代碼，沒有送忘記')
  answer = 'no_lock'
  await assert.rejects(phone.restore('Z'), e => phone.errorText(e) === NO_LOCK_TEXT)
  assert.equal(await phone.ownFingerprint(), '')
})

test('#5006 認得的電腦：三個平台各拿自己那一份，缺了哪個方法會講出來，網頁回不支援', async () => {
  const web = transportsFor(capsWeb).knownDevices
  assert.equal(transportsFor(capsDesktop).knownDevices, DEFAULT_IMPLS.desktop.knownDevices)
  assert.equal(transportsFor(capsAndroid).knownDevices, DEFAULT_IMPLS.phone.knownDevices)
  assert.notEqual(DEFAULT_IMPLS.desktop.knownDevices, DEFAULT_IMPLS.phone.knownDevices)
  for (const name of TRANSPORT_METHODS.knownDevices.filter(n => n !== 'errorText')) await assert.rejects(web[name]('N'), undefined, name)
  assert.equal(typeof web.errorText(new Error('x')), 'string')
  const orig = host
  const sent = []
  setHost({ available: true, hasEvent: false, window: null, invoke: async cmd => { sent.push(cmd); return cmd === 'android_known_token' ? '' : null } })
  try {
    for (const caps of [capsDesktop, capsAndroid]) {
      const api = transportsFor(caps).knownDevices
      await api.list()
      await api.forget('N').catch(() => {})
    }
  } finally { setHost(orig) }
  assert.deepEqual(sent, ['device_known_list', 'device_known_forget', 'android_known_list', 'android_known_token'], '手機沒有本人確認就不送忘記')
  const broken = { ...DEFAULT_IMPLS, phone: { ...DEFAULT_IMPLS.phone, knownDevices: {} } }
  assert.throws(() => transportsFor(capsAndroid, broken), /phone 傳輸缺少方法：.*knownDevices\.forget/)
})

test('#5006 認得的電腦：名單頁不再用平台分，三個動作都從 ops-transport 拿', () => {
  const page = read('pages/list/launch-state.mjs')
  assert.doesNotMatch(page, /knownPeers\.(list|forget|restore)|knownDeviceApi\.(list|forget|restore|ownFingerprint)|isPhone \?|if \(isPhone\)/)
  for (const name of ['list', 'forget', 'restore', 'ownFingerprint', 'errorText']) assert.ok(page.includes(`knownDevicesApi.${name}(`), name)
  const src = read('pages/list/ops-transport.mjs').replace(/^import .*$/gm, '').replace(/^export const /gm, 'const ')
  const load = caps => new Function('caps', 'transportsFor', 'authApi', `${src}\nreturn knownDevicesApi`)(caps, transportsFor, {})
  assert.equal(load(capsDesktop), DEFAULT_IMPLS.desktop.knownDevices)
  assert.equal(load(capsAndroid), DEFAULT_IMPLS.phone.knownDevices)
})
