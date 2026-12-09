// 依能力挑傳輸（#3185，總單 #3179 階段 4 第一張）：shells/transports.mjs 的 transportsFor。
// 對假主機驗：電腦與手機兩份傳輸送出的指令一致（手機 start 只差一次性憑證）、挑選邏輯、網頁與缺方法丟白話錯誤、入口真的走它。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, TRANSPORT_METHODS, missingMethods, transportKindOf, transportsFor } from '../../ui/shells/transports.mjs'
import { makeMobileRemoteInputApi, makeMobileRemoteViewApi } from '../../ui/lib/mobile/mobile-remote-view.mjs'

const read = rel => fs.readFileSync(fileURLToPath(new URL(`../../ui/${rel}`, import.meta.url)), 'utf8')

const PEERS = { peers: [{ node: 'H', name: '家用機', confirmed: true, fp: 'ab'.repeat(32) }] }
const TOKEN = 'c'.repeat(64)
/** 假主機：記下每一筆指令；認得的電腦列表與一次性憑證給固定答案 */
function withFakeHost(fn) {
  const calls = []
  const orig = host
  setHost({
    available: true, hasEvent: false, window: null,
    invoke: async (cmd, args) => {
      if (cmd === 'android_known_list') return PEERS
      if (cmd === 'android_known_token') return TOKEN
      calls.push([cmd, args])
      return cmd === 'relay_sent_status' ? { status: [] } : 'ok'
    },
  })
  return fn(calls).finally(() => setHost(orig))
}

/** 手機看畫面與打字的假確認：一律通過（真的生物辨識在外殼，這裡只驗送出的指令） */
const phoneImpls = () => ({
  ...DEFAULT_IMPLS,
  phone: {
    relay: DEFAULT_IMPLS.phone.relay,
    remoteView: makeMobileRemoteViewApi({ confirm: async () => 'ok' }),
    remoteInput: makeMobileRemoteInputApi({ confirm: async () => 'ok' }),
  },
})

/** 把同一組呼叫各自送一遍，回兩邊送出的指令 */
async function sendBoth(impls, run) {
  const out = {}
  for (const [kind, caps] of [['desktop', capsDesktop], ['phone', capsAndroid]]) {
    await withFakeHost(async calls => { await run(transportsFor(caps, impls)); out[kind] = calls.map(c => JSON.parse(JSON.stringify(c))) })
  }
  return out
}

test('relay：電腦與手機送出的指令與參數逐筆相同（11 個方法）', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    await t.relay.list(); await t.relay.inbox(); await t.relay.ack(['a', 'b']); await t.relay.send({ to: 'x', body: 'hi' })
    await t.relay.history('N', 'claude', 'p1', 5, 20); await t.relay.sentStatus(['m1']); await t.relay.readSync({ ids: ['m1'] })
    await t.relay.avatar('N'); await t.relay.partnerAvatar('p1'); await t.relay.setAvatar('data:image/png;base64,AA'); await t.relay.sendAttachment({ name: 'f' })
  })
  assert.equal(both.desktop.length, TRANSPORT_METHODS.relay.length, '11 個方法各送一筆')
  assert.deepEqual(both.phone, both.desktop)
})

test('remoteView：available／start／pause／stop 送出的指令相同', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    assert.equal(await t.remoteView.available('H'), 'ok')
    await t.remoteView.start('H', 'p1', 'm1'); await t.remoteView.pause('v1', true); await t.remoteView.stop('v1')
  })
  assert.equal(both.desktop.length, 4)
  assert.deepEqual(both.phone, both.desktop)
})

test('remoteInput：send／pause／stop 相同；start 手機只多一次性憑證 challenge', async () => {
  const both = await sendBoth(phoneImpls(), async t => {
    await t.remoteInput.start('H', 'p1', 'm1'); await t.remoteInput.send('v1', 'ls', true); await t.remoteInput.pause('v1', false); await t.remoteInput.stop('v1')
  })
  assert.equal(both.desktop.length, 4)
  assert.deepEqual(both.phone.slice(1), both.desktop.slice(1))
  const [dCmd, dArgs] = both.desktop[0], [pCmd, pArgs] = both.phone[0]
  assert.equal(pCmd, dCmd)
  assert.equal(Object.hasOwn(dArgs, 'challenge'), false)
  assert.equal(pArgs.challenge, TOKEN)
  const { challenge, ...rest } = pArgs
  assert.deepEqual(rest, dArgs, '拿掉 challenge 之後逐欄相同')
})

test('手機本人確認沒過就什麼都不送（取消與沒設鎖）', async () => {
  for (const r of ['cancel', 'no_lock']) {
    await withFakeHost(async calls => {
      const view = makeMobileRemoteViewApi({ confirm: async () => r }), input = makeMobileRemoteInputApi({ confirm: async () => r })
      await assert.rejects(() => view.start('H', 'p1', null))
      await assert.rejects(() => input.start('H', 'p1', null))
      assert.deepEqual(calls, [])
    })
  }
})

test('挑選：電腦拿電腦那份、手機拿手機那份（同一個物件）；網頁丟白話錯誤', () => {
  const d = transportsFor(capsDesktop), p = transportsFor(capsAndroid)
  assert.equal(d.kind, 'desktop')
  assert.equal(p.kind, 'phone')
  assert.equal(d.relay, DEFAULT_IMPLS.desktop.relay)
  assert.equal(d.remoteView, DEFAULT_IMPLS.desktop.remoteView)
  assert.equal(d.remoteInput, DEFAULT_IMPLS.desktop.remoteInput)
  assert.equal(p.relay, DEFAULT_IMPLS.phone.relay)
  assert.equal(p.remoteView, DEFAULT_IMPLS.phone.remoteView)
  assert.equal(p.remoteInput, DEFAULT_IMPLS.phone.remoteInput)
  assert.notEqual(d.relay, p.relay)
  assert.equal(transportKindOf(capsWeb), 'web')
  assert.throws(() => transportsFor(capsWeb), /web.*還沒做/)
  assert.throws(() => transportsFor({}), /還沒做/)
  assert.throws(() => transportsFor(undefined), /還沒做/)
})

test('缺方法就丟錯，並指出缺哪一個', () => {
  const { remoteInput, ...noInput } = DEFAULT_IMPLS.desktop
  assert.deepEqual(missingMethods(DEFAULT_IMPLS.desktop), [])
  assert.deepEqual(missingMethods(DEFAULT_IMPLS.phone), [])
  assert.equal(missingMethods(noInput).length, TRANSPORT_METHODS.remoteInput.length)
  assert.throws(() => transportsFor(capsDesktop, { ...DEFAULT_IMPLS, desktop: noInput }), /desktop 傳輸缺少方法：remoteInput\.start/)
  const partial = { ...DEFAULT_IMPLS.phone, relay: { ...DEFAULT_IMPLS.phone.relay, ack: undefined } }
  assert.throws(() => transportsFor(capsAndroid, { ...DEFAULT_IMPLS, phone: partial }), /relay\.ack/)
})

test('接線：名單核心與手機啟動前段只經 transportsFor 取傳輸，不再直接 import 兩邊的實作', () => {
  const roster = read('pages/list/core-roster.mjs'), boot = read('pages/m/boot.mjs'), m = read('pages/m/m.js')
  assert.match(roster, /transportsFor\(capsDesktop\)/)
  assert.match(boot, /transportsFor\(capsAndroid\)/)
  const importOf = (src, name) => new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from`).test(src)
  assert.equal(importOf(roster, 'transport'), false, 'core-roster 不直接 import 電腦的 transport')
  assert.equal(importOf(roster, 'remoteViewApi'), false)
  assert.equal(importOf(boot, 'mobileRelayApi'), false, 'boot 不直接 import 手機的 mobileRelayApi')
  assert.doesNotMatch(m, /from '[^']*mobile-remote-view\.mjs'/, 'm.js 不直接 import 手機的看畫面實作')
  assert.match(m, /phoneRemoteView as mobileRemoteViewApi, phoneRemoteInput as mobileRemoteInputApi/, 'm.js 從 boot 取（boot 經 transportsFor 挑）')
  assert.equal(importOf(read('pages/list/list.js'), 'remoteInputApi'), false)
})
