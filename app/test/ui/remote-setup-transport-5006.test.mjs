import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, PHONE_ONLY_METHODS, missingPhoneOnly, transportsFor } from '../../ui/shells/transports.mjs'
import { mobileSetupApi } from '../../ui/lib/core/tauri.mjs'

const read = rel => fs.readFileSync(fileURLToPath(new URL(`../../ui/${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const FIVE = ['remoteStatus', 'remoteRequest', 'deviceRequest', 'deviceFetch', 'deviceCancel']

function withFakeHost(fn) {
  const calls = []
  const orig = host
  setHost({
    available: true, hasEvent: false, window: null,
    invoke: async (cmd, args) => { calls.push([cmd, args]); return 'ok' },
  })
  return fn(calls).finally(() => setHost(orig))
}

test('#5006 手機專屬那一格：清單只有遠端裝 CLI 五個方法，手機的實作組跟清單一組不多一組不少，就是 mobileSetupApi', () => {
  assert.deepEqual(PHONE_ONLY_METHODS, { remoteSetup: FIVE, accountPhone: ['run', 'switchVendors'] })
  assert.deepEqual(Object.keys(DEFAULT_IMPLS.phone.phoneOnly), Object.keys(PHONE_ONLY_METHODS))
  assert.equal(DEFAULT_IMPLS.phone.phoneOnly.remoteSetup, mobileSetupApi)
  assert.equal(transportsFor(capsAndroid).phoneOnly.remoteSetup, mobileSetupApi)
  assert.equal(transportsFor(capsDesktop).phoneOnly, null)
  assert.equal(transportsFor(capsWeb).phoneOnly, null)
})

test('#5006 手機缺 phoneOnly 或缺方法就丟白話錯誤；電腦與網頁沒有 phoneOnly 不丟，就算塞了也不外露', () => {
  const broken = { ...DEFAULT_IMPLS, phone: { ...DEFAULT_IMPLS.phone, phoneOnly: { remoteSetup: {} } } }
  assert.throws(() => transportsFor(capsAndroid, broken), /phone 傳輸缺少方法：.*phoneOnly\.remoteSetup\.remoteStatus/)
  const none = { ...DEFAULT_IMPLS, phone: { ...DEFAULT_IMPLS.phone, phoneOnly: undefined } }
  assert.throws(() => transportsFor(capsAndroid, none), /phone 傳輸缺少方法：.*phoneOnly\.remoteSetup\.deviceCancel/)
  assert.deepEqual(missingPhoneOnly(DEFAULT_IMPLS.phone), [])
  assert.doesNotThrow(() => transportsFor(capsDesktop))
  assert.doesNotThrow(() => transportsFor(capsWeb))
  const stuffed = { ...DEFAULT_IMPLS, desktop: { ...DEFAULT_IMPLS.desktop, phoneOnly: DEFAULT_IMPLS.phone.phoneOnly } }
  assert.equal(transportsFor(capsDesktop, stuffed).phoneOnly, null)
})

test('#5006 ops-transport 依能力表給遠端裝 CLI：只有手機拿到 mobileSetupApi，電腦與網頁是 undefined', () => {
  const src = read('pages/list/ops-transport.mjs').replace(/^import .*$/gm, '').replace(/^export const /gm, 'const ')
  const load = caps => new Function('caps', 'transportsFor', 'authApi', `${src}\nreturn { remoteSetupApi }`)(caps, transportsFor, {})
  assert.equal(load(capsDesktop).remoteSetupApi, undefined)
  assert.equal(load(capsAndroid).remoteSetupApi, mobileSetupApi)
  assert.equal(load(capsWeb).remoteSetupApi, undefined)
})

test('#5006 經 transportsFor 取到的遠端裝 CLI 送出的指令與參數，跟收進來之前一樣', async () => {
  const setup = transportsFor(capsAndroid).phoneOnly.remoteSetup
  await withFakeHost(async calls => {
    await setup.remoteStatus()
    await setup.remoteRequest('N', true)
    await setup.remoteRequest('N')
    await setup.deviceRequest('N', 'codex')
    await setup.deviceFetch('r')
    await setup.deviceCancel('r')
    assert.deepEqual(calls.map(c => [c[0], c[1] ?? null]), [
      ['setup_remote_status', null],
      ['setup_remote_request', { node: 'N', mode: 'relogin' }],
      ['setup_remote_request', { node: 'N' }],
      ['setup_device_request', { node: 'N', vendor: 'codex' }],
      ['setup_device_fetch', { rid: 'r' }],
      ['setup_device_cancel', { rid: 'r' }],
    ])
  })
})

test('#5006 原始碼：名單頁的遠端裝 CLI 不再用 isPhone 挑、不自己拿 mobileSetupApi，改取 ops-transport 的 remoteSetupApi', () => {
  const js = read('pages/list/list.js')
  assert.doesNotMatch(js, /mobileSetupApi/)
  assert.doesNotMatch(js, /isPhone \? createRemoteCli/)
  assert.match(js, /^import \{ remoteSetupApi \} from '\.\/ops-transport\.mjs'$/m)
  assert.match(js, /const narrowRemoteCli = remoteSetupApi \? createRemoteCli\(\{ api: remoteSetupApi,/)
  assert.match(read('shells/transports.mjs'), /phoneOnly: Object\.freeze\(\{ remoteSetup: mobileSetupApi, /)
  assert.match(read('pages/list/ops-transport.mjs'), /remoteSetup: remoteSetupApi, accountPhone: accountPhoneApi \} = picked\.phoneOnly \?\? \{\}/)
  const doc = read('../../docs/唯一出口.md').split('\n').find(l => l.startsWith('| 依平台能力挑傳輸'))
  assert.ok(doc.includes('PHONE_ONLY_METHODS'))
  for (const name of FIVE) assert.ok(doc.includes(`\`${name}\``), name)
})
