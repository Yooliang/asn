import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { lift } from '../helpers/lift.mjs'
import { codexHere } from '../../ui/lib/account/claude-accounts.mjs'
import { STATE, vendorState } from '../../ui/lib/device/device-state.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { GUIDE_VENDORS, guideRows, localVendorStates } from '../../ui/lib/device/new-computer-guide.mjs'
import { loggedOutFromStates, vendorStatesOf } from '../../ui/lib/launch/auto-run.mjs'
import { authSections } from '../../ui/parts/device-auth.mjs'
import { normalizeCatKey } from '../../ui/lib/settings/settings-cats.mjs'

const PAGE = 'ui/pages/list/use-devices-voice.mjs'
const OWN = { login: 'not_needed' }
const OUT = { login: 'out' }
const PLUS = { email: 'me@x.test', plan: 'plus', mode: 'chatgpt' }
const KEY = { email: '', plan: '', mode: 'api_key' }
const SAYS = '接自己的供應商，不用登入'
const SELF = 'H-1111'

const deviceOf = (codex, cli) => buildDeviceTree({
  friends: [{ id: `${SELF}/小文`, node: SELF, device: '家用機', agent: '小文', engine: 'claude', status: 'online' }],
  nodeOrder: [SELF], selfNode: SELF, launchers: { [SELF]: { profiles: [{ id: 'claude' }, { id: 'codex' }] } },
  self: { claude: [], grok: [], codex: codexHere(codex, '', cli) },
})[0]
const codexRow = d => d.vendors.find(v => v.key === 'codex')

const guideOf = (codex, cli, busy = false) => {
  const accounts = { state: { list: [], current: null, grok: [], codex, codexErr: '' } }
  const cliStatus = { value: { codex: cli } }
  const codexSelf = lift(PAGE, 'const codexSelf = computed(', 'cliStatus.value.codex))', { computed: fn => ({ get value() { return fn() } }), codexHere, accounts, cliStatus })
  const states = lift(PAGE, 'const guideStates = computed(', '\n    }))', { computed: fn => fn, localVendorStates, cliTools: { value: { codex: {} } }, acctReady: { value: true }, GUIDE_VENDORS, cliInstalled: () => true, accounts, codexSelf, cliStatus, cliStatusBusy: { value: busy } })()
  return guideRows({ states }).find(r => r.key === 'codex')
}

test('#9303 設備頁：接自己的供應商寫「不用登入」，不寫已登入也不寫還沒登入', () => {
  const device = deviceOf(null, OWN)
  const row = codexRow(device)
  assert.deepEqual([row.state, row.stateText, row.account, row.accounts.length], [STATE.NOT_NEEDED, SAYS, SAYS, 0])
  assert.equal(authSections(device).find(v => v.key === 'codex').note, SAYS)
  assert.equal(loggedOutFromStates(vendorStatesOf(device)).codex, undefined)
})

test('#9303 真的沒登入、狀態還沒查到、用帳號登入、用 API 金鑰登入：照舊', () => {
  for (const cli of [OUT, { login: 'unknown' }, undefined]) assert.equal(codexRow(deviceOf(null, cli)).state, STATE.INSTALLED_LOGGED_OUT)
  assert.equal(loggedOutFromStates(vendorStatesOf(deviceOf(null, OUT))).codex, true)
  for (const codex of [PLUS, KEY]) assert.equal(codexRow(deviceOf(codex, OWN)).state, STATE.LOGGED_IN, '有登入就以登入為準')
})

test('#9303 新電腦引導：不用登入的直接給「開一個視窗」，沒登入的照舊給登入', () => {
  assert.deepEqual([guideOf(null, OWN), guideOf(null, OUT), guideOf(null, undefined), guideOf(PLUS, undefined)].map(r => r.action), ['open', 'login', 'login', 'open'])
})

test('#9303 狀態還在查：引導先寫檢查中，不叫人登入；查不到就照舊給登入；有帳號、查過的不用等', () => {
  assert.deepEqual([guideOf(null, undefined, true), guideOf(null, undefined, false), guideOf(PLUS, undefined, true), guideOf(null, OUT, true)].map(r => (r.checking ? 'checking' : r.action)), ['checking', 'login', 'open', 'login'])
})

test('#9303 只有這台的 Codex 算：沒登入的 Claude 照舊寫還沒登入', () => {
  const claude = deviceOf(null, OWN).vendors.find(v => v.key === 'claude')
  assert.equal(claude.state, STATE.INSTALLED_LOGGED_OUT)
})

test('#9303 沒裝就是沒裝；不知道有沒有裝也照實說不用登入', () => {
  const state = installed => vendorState({ isSelf: true, noLogin: true, installed }).state
  assert.deepEqual([false, null, true].map(state), [STATE.NOT_INSTALLED, STATE.NOT_NEEDED, STATE.NOT_NEEDED])
})

test('#9303 引導一出現就查登入狀態；按「重新檢查」略過快取重查', async () => {
  const asked = [], on = { value: false }
  let changed = null
  lift(PAGE, 'watch(() => guideOnPartners', '{ immediate: true })', { watch: (get, run) => { changed = () => run(get()) }, guideOnPartners: { value: false }, guideOnChats: on, refreshCliStatus: force => { asked.push(force) } })
  changed()
  on.value = true
  changed()
  assert.deepEqual(asked, [false], '引導沒出現就不查')
  const none = async () => {}
  await lift(PAGE, 'const guideRecheck = async () => {', '= false } }', { guideRechecking: { value: false }, refreshCliTools: none, refreshCliStatus: async force => { asked.push(force) }, accounts: { refresh: none } })()
  assert.deepEqual(asked, [false, true])
})

test('#9303 進設備頁就查登入狀態', () => {
  const asked = []
  const none = () => {}
  const shown = lift('ui/pages/list/list.js', 'const settingShown = k => {', '\n    }', { normalizeCatKey, taskMgr: { close: none }, advancedVendorOf: () => '', refreshCliStatus: force => { asked.push(force) }, loadPiSetup: none, SECURITY_KEY: 'security', accounts: { openPage: none, refreshQuota: none } })
  shown('look')
  shown('devices')
  assert.deepEqual(asked, [false])
})

test('#9303 設備頁拿的是同一份 Codex 狀態', () => {
  assert.match(readFileSync(new URL(`../../${PAGE}`, import.meta.url), 'utf8'), /grok: accounts\.state\.grok, codex: codexSelf\.value \}/)
})
