import { switchableVendors } from '../../ui/lib/account/switch-vendors.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { host, setHost } from '../../ui/lib/core/host.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'

const read = rel => fs.readFileSync(fileURLToPath(new URL(`../../ui/${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

async function commandsOf(caps) {
  const calls = []
  const orig = host
  setHost({ available: true, hasEvent: false, window: null, invoke: async (cmd, args) => { calls.push([cmd, args]); return 'ok' } })
  try {
    const api = transportsFor(caps).accounts
    for (const run of [() => api.roster(), () => api.remoteList('N'), () => api.remoteRequest('N', 'a@b', 'claude'), () => api.remoteStatus(['1']), () => api.remoteAsk('N'), () => api.list()]) await run().catch(e => calls.push(['不支援', e.message]))
  } finally { setHost(orig) }
  return calls
}

const ARGS = [undefined, { node: 'N' }, { node: 'N', email: 'a@b', vendor: 'claude' }, { ids: ['1'] }, { node: 'N', ask: true }]

test('#5006 帳號：電腦送電腦指令、手機送手機指令，參數相同，其餘方法兩邊同指令', async () => {
  const names = calls => calls.map(c => c[0])
  const desk = await commandsOf(capsDesktop)
  const phone = await commandsOf(capsAndroid)
  assert.deepEqual(names(desk), ['acct_roster', 'acct_remote_list', 'acct_remote_request', 'acct_remote_status', 'acct_remote_list', 'claude_accounts_list'])
  assert.deepEqual(names(phone), ['android_acct_roster', 'android_acct_list', 'android_acct_switch', 'android_acct_status', 'android_acct_list', 'claude_accounts_list'])
  for (const calls of [desk, phone]) assert.deepEqual(calls.slice(0, 5).map(c => c[1]), ARGS)
})

test('#5006 帳號：網頁讀別台、切換、查結果、問登入走手機那組指令，別台帳號總表回不支援', async () => {
  const web = await commandsOf(capsWeb)
  assert.deepEqual(web.map(c => c[0]), ['不支援', 'android_acct_list', 'android_acct_switch', 'android_acct_status', 'android_acct_list', 'claude_accounts_list'])
  assert.deepEqual(web.slice(1, 5).map(c => c[1]), ARGS.slice(1))
})

test('#5006 帳號：可取消的遠端切換與能切哪幾家手機和網頁都有、電腦沒有，缺了就報出來', () => {
  for (const caps of [capsAndroid, capsWeb]) {
    const acct = transportsFor(caps).accountPhone
    assert.equal(typeof acct.run, 'function')
    assert.deepEqual(acct.switchVendors(), switchableVendors())
  }
  assert.equal(transportsFor(capsDesktop).accountPhone, null)
  for (const [kind, caps] of [['phone', capsAndroid], ['web', capsWeb]]) {
    const broken = { ...DEFAULT_IMPLS, [kind]: { ...DEFAULT_IMPLS[kind], accountPhone: {} } }
    assert.throws(() => transportsFor(caps, broken), new RegExp(`${kind} 傳輸缺少方法：.*accountPhone\\.run`))
  }
})

test('#5006 帳號：名單頁組帳號介面的指令與切換都從 ops-transport 拿', () => {
  const page = read('pages/list/use-devices-voice.mjs')
  assert.doesNotMatch(page, /makeAccountsApi|PHONE_ACCOUNT_CMDS|mobileAccountApi|acctRowRun/)
  const src = read('pages/list/ops-transport.mjs').replace(/^import .*$/gm, '').replace(/^export const /gm, 'const ')
  const load = caps => new Function('caps', 'transportsFor', 'authApi', `${src}\nreturn { accountsApi, accountPhoneApi }`)(caps, transportsFor, {})
  assert.equal(load(capsAndroid).accountsApi, DEFAULT_IMPLS.phone.accounts)
  assert.equal(load(capsAndroid).accountPhoneApi, DEFAULT_IMPLS.phone.accountPhone)
  assert.equal(load(capsWeb).accountsApi, DEFAULT_IMPLS.web.accounts)
  assert.equal(load(capsWeb).accountPhoneApi, DEFAULT_IMPLS.web.accountPhone)
  assert.equal(load(capsDesktop).accountsApi, DEFAULT_IMPLS.desktop.accounts)
  assert.equal(load(capsDesktop).accountPhoneApi, null)
})
