import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, TRANSPORT_METHODS, missingMethods, transportsFor } from '../../ui/shells/transports.mjs'
import { knownPeers } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { useNarrowPeerVerify } from '../../ui/pages/list/use-narrow-peer-verify.mjs'
import { WEB_UNSUPPORTED_CODE } from '../../ui/lib/web/web-errors.mjs'

const read = rel => fs.readFileSync(fileURLToPath(new URL(`../../ui/${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

test('#5006 認指紋進 transportsFor：電腦與手機各有 challenge、pick，手機那份就是 knownPeers（窄版設定頁要的 list 在裡面），電腦那份沒有 list', () => {
  assert.deepEqual(TRANSPORT_METHODS.peerVerify, ['challenge', 'pick'])
  const desk = transportsFor(capsDesktop).peerVerify
  const phone = transportsFor(capsAndroid).peerVerify
  for (const t of [desk, phone]) for (const m of ['challenge', 'pick']) assert.equal(typeof t[m], 'function', m)
  assert.equal(phone, knownPeers)
  assert.equal(typeof phone.list, 'function')
  assert.equal(desk.list, undefined)
  assert.notEqual(desk, phone)
  const miss = missingMethods({ ...DEFAULT_IMPLS.phone, peerVerify: {} })
  assert.ok(miss.includes('peerVerify.challenge') && miss.includes('peerVerify.pick'))
})

test('#5006 網頁拿到的認指紋組：challenge、pick 都丟「網頁版還沒有這個功能」，不碰電腦那份', async () => {
  const web = transportsFor(capsWeb).peerVerify
  assert.notEqual(web, DEFAULT_IMPLS.desktop.peerVerify)
  await assert.rejects(() => web.challenge({ node: 'W' }), { code: WEB_UNSUPPORTED_CODE })
  await assert.rejects(() => web.pick('id', 0, 'W'), { code: WEB_UNSUPPORTED_CODE })
})

test('#5006 ops-transport 依能力表給認指紋：登入抽屜三個平台各拿自己那組，窄版設定頁那份只有手機有', () => {
  const src = read('pages/list/ops-transport.mjs').replace(/^import .*$/gm, '').replace(/^export const /gm, 'const ')
  const load = caps => new Function('caps', 'transportsFor', `${src}\nreturn { peerVerifyApi, narrowPeerVerifyApi }`)(caps, transportsFor)
  const desk = load(capsDesktop)
  const phone = load(capsAndroid)
  const web = load(capsWeb)
  assert.equal(desk.peerVerifyApi, DEFAULT_IMPLS.desktop.peerVerify)
  assert.equal(phone.peerVerifyApi, DEFAULT_IMPLS.phone.peerVerify)
  assert.equal(web.peerVerifyApi, DEFAULT_IMPLS.web.peerVerify)
  assert.equal(phone.narrowPeerVerifyApi, knownPeers)
  assert.equal(desk.narrowPeerVerifyApi, null)
  assert.equal(web.narrowPeerVerifyApi, null)
})

test('#5006 useNarrowPeerVerify 不再自己認平台：不給 api 就是 null，給了 api 才建流程並讀一次認得的電腦', async () => {
  const watched = []
  const watch = (source, fn) => watched.push([source, fn])
  assert.equal(useNarrowPeerVerify({ reactive: x => x, watch, panel: () => null }), null)
  assert.equal(useNarrowPeerVerify({ api: null, reactive: x => x, watch, panel: () => null }), null)
  assert.equal(watched.length, 0)
  let reads = 0
  const api = { list: async () => { reads++; return [] }, challenge: async () => null, pick: async () => 'done' }
  const pv = useNarrowPeerVerify({ api, reactive: x => x, watch, panel: () => ({ catKey: 'devices', dev: 'W' }) })
  await tick()
  assert.ok(pv)
  assert.equal(reads, 1)
  assert.equal(watched.length, 2)
})

test('#5006 原始碼：認指紋的兩處接線不再用 isPhone 挑，也不自己 import 電腦與手機兩份', () => {
  const narrow = read('pages/list/use-narrow-peer-verify.mjs')
  assert.doesNotMatch(narrow, /isPhone/)
  assert.doesNotMatch(narrow, /mobile-known-peers/)
  const js = read('pages/list/list.js')
  assert.doesNotMatch(js, /makeDeskPeerVerify|knownPeers/)
  assert.match(js, /^import \{ narrowPeerVerifyApi, peerVerifyApi \} from '\.\/ops-transport\.mjs'$/m)
  assert.match(js, /verifyApi: peerVerifyApi,/)
  assert.match(js, /useNarrowPeerVerify\(\{ api: narrowPeerVerifyApi, /)
  assert.match(read('pages/list/ops-transport.mjs'), /export const narrowPeerVerifyApi = picked\.kind === 'phone' \? peerVerifyApi : null/)
  assert.match(read('shells/transports.mjs'), /peerVerify: makeDeskPeerVerify\(\)/)
  assert.match(read('shells/transports.mjs'), /peerVerify: knownPeers/)
})
