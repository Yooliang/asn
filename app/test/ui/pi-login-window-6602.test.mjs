import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { makePiLoginApi } from '../../ui/lib/core/tauri.mjs'
import { createRemoteSetup } from '../../ui/lib/mobile/remote-cli.mjs'
import { setupErrorText } from '../../ui/lib/mobile/mobile-setup.mjs'

const CANNOT = '那台電腦開不了登入視窗，請到那台電腦登入'

test('#6602 開登入視窗的出口：本機一支，別台沿用遠端請求與查狀態的指令', async () => {
  const calls = []
  const api = makePiLoginApi(async (cmd, args) => { calls.push([cmd, args]) })
  await api.open()
  await api.remoteRequest('PC')
  await api.remoteStatus()
  assert.deepEqual(calls, [['pi_login_open', undefined], ['setup_remote_request', { node: 'PC', mode: 'login_window' }], ['setup_remote_status', undefined]])
})

test('#6602 那台開不了時，後台的代碼換成「請到那台電腦登入」，不說成版本太舊', () => {
  assert.equal(setupErrorText('setup:login_window_unavailable'), CANNOT)
})

test('#6602 開不了時的那一句，資料庫、電腦版、畫面是同一句', () => {
  const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')
  assert.ok(read('supabase/migrations/20261229916000_setup_login_window.sql').includes(`detail = ''${CANNOT}''`))
  assert.equal(JSON.parse(read('shared/i18n/zh-Hant.json'))['accounts.login_window_bad'], CANNOT)
  assert.ok(/fn login_window_unavailable\(\) -> String \{\s*crate::i18n::text\("zh-Hant", "accounts\.login_window_bad"/.test(read('app/src-tauri/src/relay/presence_loop.rs')))
})

test('#6602 引導畫面可以直接把這個出口交給既有的送出與查結果流程', async () => {
  const run = async (invoke) => {
    const flow = createRemoteSetup({ api: makePiLoginApi(invoke), reactive: x => x, setIntervalFn: () => 1, clearIntervalFn: () => {} })
    flow.ask('PC')
    await flow.yes()
    await flow.poll()
    const { ok, stage, text } = flow.st
    return { ok, stage, text }
  }
  const nodes = (state, detail) => ({ nodes: [{ id: 'PC', setup: { state, detail } }] })
  assert.deepEqual(await run(async cmd => (cmd === 'setup_remote_status' ? nodes('done', '開好了') : { ok: true })), { ok: true, stage: 'done', text: '開好了' })
  assert.deepEqual(await run(async cmd => (cmd === 'setup_remote_status' ? nodes('failed', CANNOT) : { ok: true })), { ok: false, stage: 'done', text: CANNOT })
  assert.deepEqual(await run(async () => { throw new Error('setup:login_window_unavailable') }), { ok: false, stage: 'done', text: CANNOT })
})
