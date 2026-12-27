// #1548 ⑤ 設定頁 Claude 那一列的「進行安裝／進行更新」（旗標預設關；只有 Claude；先確認再安裝）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AGENT_INSTALL_UI, LAUNCH_INSTALL_BTN } from '../../ui/lib/core/flags.mjs'
import { TOOL_INSTALL_TEXT, createToolInstall, installBtnKind, installRowView } from '../../ui/lib/launch/tool-install.mjs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const rd = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const IDS = ['claude', 'codex', 'agy', 'grok', 'pi']
const behind = { version_state: 'behind', latest: '2.1.0' }
const view = o => installRowView({ enabled: true, toolId: 'claude', installAvail: true, installed: true, status: {}, ...o })

test('#1548 ⑤ 旗標預設關：五家都沒有鈕（整個不渲染，不是灰掉）', () => {
  assert.equal(LAUNCH_INSTALL_BTN, false)
  for (const id of IDS) for (const installed of [true, false]) for (const status of [behind, { version_state: 'latest' }, undefined]) {
    assert.equal(installRowView({ toolId: id, installAvail: true, installed, status }), null, `${id} ${installed}`)   // 預設旗標
    assert.equal(installRowView({ enabled: false, toolId: id, installAvail: true, installed, status }), null)
  }
  // 畫面樣板：鈕全包在 v-if="t.install" 裡（null 就不產生 DOM），沒有 :disabled 偽裝
})

test('#1548 ⑤ 旗標開：只有 Claude、沒裝＝進行安裝、有新版＝進行更新；其他狀態與其他四家都沒有', () => {
  assert.equal(view({ installed: false }).label, '進行安裝')
  assert.equal(view({ installed: false }).showButton, true)
  assert.equal(view({ status: behind }).label, '進行更新')
  assert.equal(view({ status: behind }).showButton, true)
  for (const status of [{ version_state: 'latest' }, { version_state: 'unknown' }, undefined, { version_state: 'behind', latest: '' }]) {
    assert.equal(view({ status }), null, JSON.stringify(status))   // 已是最新、暫時查不到、裝了但查不到最新
  }
  for (const id of IDS.filter(i => i !== 'claude')) for (const installed of [true, false]) for (const status of [behind, undefined]) {
    assert.equal(installRowView({ enabled: true, toolId: id, installAvail: true, installed, status }), null, `${id} 不放鈕`)
  }
})

test('#1548 ⑤ 這台不能由 ASN 安裝（非 Windows、install_available 假或沒回）：不顯示', () => {
  for (const installAvail of [false, undefined, null, 'yes']) {
    assert.equal(view({ installAvail, installed: false }), null)
    assert.equal(view({ installAvail, status: behind }), null)
  }
})

const make = (install, refresh = async () => {}) => {
  const calls = { install: [], refresh: 0, log: [] }
  const t = createToolInstall({ reactive: o => o, install: async id => { calls.install.push(id); return install(id) }, refresh: async () => { calls.refresh++; await refresh() }, log: (...a) => calls.log.push(a) })
  return { t, calls }
}
const claudeView = (t, o) => installRowView({ enabled: true, toolId: 'claude', installAvail: true, ui: t.state, ...o })

test('#1548 ⑤ 按下先確認：取消不呼叫安裝；確認文字只講會發生什麼', () => {
  const { t, calls } = make(() => ({ ok: true, message: '', opened_login: false }))
  t.ask({ toolId: 'claude', kind: 'install' })
  const v = claudeView(t, { installed: false, status: undefined })
  assert.equal(v.showButton, false)
  assert.equal(v.confirm.yes, '同意並安裝')
  assert.match(v.confirm.text, /驗過數位簽章/)
  assert.doesNotMatch(v.confirm.text, /[？?]$|怎麼/)
  t.decline()
  assert.deepEqual([t.state.stage, calls.install.length, calls.refresh], ['idle', 0, 0])
  t.ask({ toolId: 'claude', kind: 'update' })
  assert.equal(claudeView(t, { installed: true, status: behind }).confirm.yes, '同意並更新')
  for (const bad of [{ toolId: 'claude', kind: 'codex' }, { kind: 'install' }, undefined]) t.ask(bad)
  assert.deepEqual([t.state.toolId, t.state.kind], ['claude', 'update'], '不認得的種類、沒說是哪一家的不理')
})

test('#1548 ⑤ 同意後呼叫 ai_cli_install（只傳 claude）、原位顯示進度與成功、完成後重跑狀態', async () => {
  let release
  const { t, calls } = make(() => new Promise(r => { release = () => r({ ok: true, message: '內部原文', opened_login: true }) }))
  t.ask({ toolId: 'claude', kind: 'install' })
  const p = t.confirm()
  assert.equal(t.state.stage, 'running')
  const mid = claudeView(t, { installed: false, status: undefined })
  assert.equal(mid.running, TOOL_INSTALL_TEXT.runningInstall)
  assert.equal(mid.showButton, false, '進行中不能再按')
  t.ask({ toolId: 'claude', kind: 'install' }); assert.equal(t.state.stage, 'running', '進行中再按無效')
  release(); await p
  assert.deepEqual(calls.install, ['claude'])
  assert.equal(calls.refresh, 1)
  const done = claudeView(t, { installed: true, status: { version_state: 'latest' } })
  assert.equal(done.result.ok, true)
  assert.match(done.result.text, /已安裝完成/)
  assert.doesNotMatch(done.result.text, /內部原文/)
  assert.equal(done.showButton, false, '裝好、重查後鈕消失，結果那行字留著')
})

test('#1548 ⑤ 失敗（回 ok:false 或丟錯）：白話顯示、原文只進 log、完成後一樣重跑狀態、鈕還在可重試', async () => {
  for (const fail of [() => ({ ok: false, message: 'HTTP 503 C:\\secret\\path', opened_login: false }), () => { throw new Error('boom 0x80070005') }]) {
    const { t, calls } = make(fail)
    t.ask({ toolId: 'claude', kind: 'install' }); await t.confirm()
    const v = claudeView(t, { installed: false, status: undefined })
    assert.equal(v.result.ok, false)
    assert.equal(v.result.text, TOOL_INSTALL_TEXT.failInstall)
    assert.doesNotMatch(v.result.text, /503|secret|boom|0x8/)
    assert.match(JSON.stringify(calls.log), /503|boom/)
    assert.equal(calls.refresh, 1)
    assert.equal(v.showButton, true)
  }
  const { t, calls } = make(() => ({ ok: true, message: '', opened_login: false }), () => { throw new Error('recheck down') })
  t.ask({ toolId: 'claude', kind: 'update' }); await t.confirm()
  assert.equal(t.state.ok, true)
  assert.match(JSON.stringify(calls.log), /recheck down/)
})

test('#1548 ⑤ 接線：命令名、動作登記、不動 AGENT_INSTALL_UI、窄版按鈕靠右', () => {
  for (const op of ['launch-install-ask', 'launch-install-yes', 'launch-install-no']) assert.ok(SETTING_OPS.includes(op), op)
  assert.match(rd('ui/lib/core/tauri.mjs'), /cliInstall: toolId => invoke\('ai_cli_install', \{ toolId \}\)/)
  assert.match(rd('ui/lib/core/flags.mjs'), /LAUNCH_INSTALL_BTN === true \|\| globalThis\.__smokeLaunchInstallBtn === true/, '冒煙掛勾行為不變')
  assert.equal(AGENT_INSTALL_UI, false)
  const css = styleCss()
  assert.match(css, /\.launch-set \.launch-install-row\{flex:1 1 100%;display:flex;justify-content:flex-end\}/)
  assert.doesNotMatch(css, /launch-install-btns/, '確認的兩顆鈕改用共用元件（取消在左、同意在右），舊的排版規則已刪')
  assert.doesNotMatch(rd('ui/lib/launch/tool-install.mjs'), /怎麼安裝|怎麼更新/)
})

test('#1548 ⑤ 同意關卡：沒按過「進行安裝」就直接 confirm()（殘留事件、連點）不會呼叫後端；進行中、做完後再 confirm() 也不重複安裝', async () => {
  const { t, calls } = make(() => ({ ok: true, message: '', opened_login: false }))
  await t.confirm()
  assert.deepEqual([t.state.stage, calls.install.length, calls.refresh], ['idle', 0, 0])
  t.ask({ toolId: 'claude', kind: 'install' }); t.decline()
  await t.confirm()
  assert.deepEqual([t.state.stage, calls.install.length], ['idle', 0])
  t.ask({ toolId: 'claude', kind: 'install' })
  const first = t.confirm()
  await t.confirm()
  await first
  await t.confirm()
  assert.deepEqual([calls.install.length, calls.refresh, t.state.stage], [1, 1, 'done'])
})

test('#1548 ⑤ 安裝狀態還不知道（偵測沒回來：installed 為 undefined／null）時不出「進行安裝」', () => {
  for (const installed of [undefined, null]) {
    assert.equal(installBtnKind({ enabled: true, toolId: 'claude', installAvail: true, installed, status: undefined }), null)
    assert.equal(view({ installed, status: undefined }), null)
    assert.equal(view({ installed, status: behind }), null, '也不出「進行更新」：沒確定裝了就不說有新版可更新')
  }
})

test('#2100 更新確認文字講明已登入就不開終端機；開不起來時結果叫人自己登入', async () => {
  const { t } = make(() => ({ ok: true, message: '', opened_login: false, login_manual: true }))
  t.ask({ toolId: 'claude', kind: 'update' })
  const v = claudeView(t, { installed: true, status: behind })
  assert.match(v.confirm.text, /已經登入就不開/)
  assert.match(v.confirm.text, /還沒登入（或查不到登入狀態）/)
  await t.confirm()
  assert.match(t.state.text, /已更新完成/)
  assert.match(t.state.text, /請自己開終端機登入 Claude/)
  const done = make(() => ({ ok: true, message: '', opened_login: false, login_manual: false }))
  done.t.ask({ toolId: 'claude', kind: 'update' })
  await done.t.confirm()
  assert.equal(done.t.state.text, TOOL_INSTALL_TEXT.doneUpdate, '已登入略過登入終端機時只寫更新完成')
})

test('#6619 記住按的是哪一家：後端收到的就是那一家；別列不會跟著跳出確認、進度、結果', async () => {
  let release
  const { t, calls } = make(() => new Promise(r => { release = () => r({ ok: false, message: '內部原文', opened_login: false }) }))
  t.ask({ toolId: 'codex', kind: 'install' })
  const claudeRow = () => claudeView(t, { installed: false, status: undefined })
  const quiet = why => { const v = claudeRow(); assert.deepEqual([v.confirm, v.running, v.result, v.showButton], [null, '', null, true], why) }
  assert.equal(t.state.stage, 'confirm')
  quiet('Codex 在確認')
  const p = t.confirm()
  quiet('Codex 在安裝')
  release(); await p
  quiet('Codex 有結果')
  assert.deepEqual(calls.install, ['codex'])
  assert.match(calls.log[0][0], /^codex /, '記錄寫的是那一家')
  t.ask({ toolId: 'claude', kind: 'install' })
  assert.equal(claudeRow().confirm.yes, '同意並安裝')
  assert.equal(claudeRow().toolId, 'claude')
  t.decline()
  assert.equal(t.state.toolId, '')
})

const dsh = { enabled: true, toolId: 'dsh', installKind: 'npm', label: 'DeepSeek Harness', installAvail: true }

test('#1917 走 npm 的工具有鈕，確認和進度寫的是那一家；官網安裝的那幾家還是沒有', () => {
  assert.equal(installRowView({ ...dsh, installed: false }).label, '進行安裝')
  assert.equal(installRowView({ ...dsh, installed: true, status: behind }).label, '進行更新')
  assert.equal(installRowView({ ...dsh, installed: false, installAvail: false }), null, '沒有 Node.js 就不出鈕')
  assert.equal(installRowView({ ...dsh, installKind: 'manual', installed: false }), null)
  for (const [kind, said] of [['install', '安裝'], ['update', '更新']]) {
    const at = stage => installRowView({ ...dsh, installed: false, ui: { toolId: 'dsh', stage, kind } })
    assert.match(at('confirm').confirm.text, new RegExp(`DeepSeek Harness.*npm 的登記簽章.*npm ${said}`))
    assert.doesNotMatch(at('confirm').confirm.text, /Claude/)
    assert.equal(at('running').running, `正在${said} DeepSeek Harness，請稍候…`)
  }
})

test('#1917 走 npm 的工具，後端寫好的白話結果直接給人看；失敗也進記錄', async () => {
  for (const ok of [true, false]) {
    const { t, calls } = make(() => ({ ok, plain: true, message: '這台電腦的 Node.js 是 20.1.0，要換成 24.22.3 以上。', opened_login: false }))
    t.ask({ toolId: 'dsh', kind: 'install' }); await t.confirm()
    assert.deepEqual([t.state.ok, t.state.text], [ok, '這台電腦的 Node.js 是 20.1.0，要換成 24.22.3 以上。'])
    assert.equal(calls.log.length, ok ? 0 : 1)
  }
})
