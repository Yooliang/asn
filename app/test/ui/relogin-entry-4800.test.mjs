import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pressReloginAsk, reloginAskRoute } from '../../ui/lib/account/auth-entry.mjs'
import { desktopAccountAuthApi, mobileAccountAuthApi } from '../../ui/lib/core/tauri.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NEW = { key: 'N', caps: { login_phone: 1 } }
const OLD = { key: 'O', caps: {} }
const run = async (value, api) => {
  const log = []
  await pressReloginAsk(value, {
    api, devOf: n => [NEW, OLD].find(d => d.key === n),
    confirm: (...a) => log.push(['confirm', ...a]), drawer: p => log.push(['drawer', p]),
    authPage: n => log.push(['auth-page', n]), show: async () => log.push(['show']),
  })
  return log
}

test('#4800 帳號頁對別台按重新登入：開下方抽屜、帶帳號與名字，並把主視窗叫到前面', async () => {
  for (const api of [desktopAccountAuthApi, mobileAccountAuthApi]) {
    assert.deepEqual(await run({ node: 'N', kind: 'remote', account: 'a@x.test', label: '家用機' }, api),
      [['drawer', { node: 'N', label: '家用機', account: 'a@x.test', route: 'device' }], ['show']])
  }
})

test('#4800 抽屜叫不出來：跳到那台的授權頁，不再出確認框', async () => {
  assert.deepEqual(await run({ node: 'N', kind: 'remote' }, { supported: () => false }), [['auth-page', 'N']])
  assert.deepEqual(await run({ node: 'N', kind: 'remote' }, undefined), [['auth-page', 'N']])
})

test('#4800 本機照舊走本機確認框', async () => {
  assert.deepEqual(await run({ node: 'S', kind: 'local' }, desktopAccountAuthApi), [['confirm', 'S', 'local']])
})

test('#4800 舊版的別台：電腦上抽屜與授權頁都做不了，留著原本的確認框；手機仍開抽屜', async () => {
  assert.deepEqual(await run({ node: 'O', kind: 'remote' }, desktopAccountAuthApi), [['confirm', 'O', 'remote']])
  assert.equal(reloginAskRoute({ kind: 'remote', dev: OLD, api: mobileAccountAuthApi }), 'drawer')
})

test('#4800 清單頁接到這個出口；通知的「去重新登入」照舊直接到那台的授權頁（#4577）', () => {
  assert.match(read('ui/pages/list/list.js'), /case 'relogin-ask': await pressReloginAsk\(value, \{ api: accountAuthApi,/)
  assert.match(read('ui/pages/list/chat-open.mjs'), /if \(go\?\.page === 'acct'\) return narrowGoto\.panel\('setting', 'devices', go\.node\)/)
})

test('#4800 寬版窗口沒有載入手機樣式，抽屜自己的樣式檔要帶遮罩與底色', () => {
  const css = read('ui/parts/relogin-drawer.css')
  assert.match(css, /\.m-ops:has\(> \.m-rl\)\{position:fixed;[^}]*inset:0;[^}]*background:/)
  assert.match(css, /\.m-ops-panel\.m-rl\{[^}]*background:var\(--panel\)/)
})

test('#4800 叫主視窗失敗（手機沒有這個指令）：抽屜照開、不往外丟、原因寫進 log', async () => {
  const log = [], said = [], info = console.info
  console.info = (...a) => said.push(a.join(' '))
  try {
    await pressReloginAsk({ node: 'N', kind: 'remote' }, {
      api: mobileAccountAuthApi, devOf: () => NEW, confirm: () => log.push('confirm'), authPage: () => log.push('auth-page'),
      drawer: () => log.push('drawer'), show: async () => { throw new Error('show_main not found') },
    })
  } finally { console.info = info }
  assert.deepEqual(log, ['drawer'])
  assert.ok(said.some(s => s.includes('show_main not found')))
})
