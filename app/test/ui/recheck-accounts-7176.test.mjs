import test from 'node:test'
import assert from 'node:assert/strict'
import { jsSource } from '../helpers/js-module.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { guideRows, localVendorStates } from '../../ui/lib/device/new-computer-guide.mjs'
import { normalizeCatKey } from '../../ui/lib/settings/settings-cats.mjs'

const codexRow = codex => guideRows({ states: localVendorStates({ detected: true, accountsReady: true, installed: { codex: true }, accounts: { codex: codex ? [{ email: codex.email, current: true }] : [] } }) }).find(r => r.key === 'codex')

function setup() {
  let login = null
  const api = { list: async () => [], current: async () => null, grokList: async () => [], codexCurrent: async () => login, modReport: async () => null, loginFailed: async () => false, quotaState: async () => null }
  return { accounts: createAccountsUi({ api, reactive: x => x, log: () => {}, rosterOn: false }), signIn: () => { login = { email: 'me@example.com' } } }
}
const lift = (file, from, to, deps) => {
  const src = jsSource(file)
  const at = src.indexOf(from)
  assert.ok(at > 0, from)
  const body = src.slice(at, src.indexOf(to, at) + to.length)
  return new Function(...Object.keys(deps), `${body}; return ${from.match(/const (\w+)/)[1]}`)(...Object.values(deps))
}

test('#7176 引導卡「重新檢查」：Codex 登入好就變成「開一個視窗」，查完按鈕才恢復', async () => {
  const { accounts, signIn } = setup()
  await accounts.refresh()
  assert.equal(codexRow(accounts.state.codex).action, 'login')
  const guideRechecking = { value: false }, seen = []
  const guideRecheck = lift('ui/pages/list/use-devices-voice.mjs', 'const guideRecheck = async () => {', '= false } }', { guideRechecking, refreshCliTools: async () => { seen.push(guideRechecking.value) }, accounts })
  signIn()
  await guideRecheck()
  assert.deepEqual(seen, [true])
  assert.equal(guideRechecking.value, false)
  assert.equal(codexRow(accounts.state.codex).action, 'open')
})

test('#7176 進設備頁、帳號頁：重讀這台的帳號；進別頁不讀', async () => {
  for (const [page, want] of [['devices', 'me@example.com'], ['accounts', 'me@example.com'], ['look', undefined]]) {
    const { accounts, signIn } = setup()
    await accounts.refresh()
    const settingShown = lift('ui/pages/list/list.js', 'const settingShown = k => {', '\n    }', { normalizeCatKey, taskMgr: { close() {} }, advancedVendorOf: () => '', refreshCliStatus: () => {}, loadPiSetup: () => {}, SECURITY_KEY: 'security', accounts })
    signIn()
    settingShown(page)
    await new Promise(r => setTimeout(r, 5))
    assert.equal(accounts.state.codex?.email, want, page)
  }
})
