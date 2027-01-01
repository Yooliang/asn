// #1548 ⑤ 設定頁 Claude 那一列的「進行安裝／進行更新」（旗標預設關；只有 Claude；先確認再安裝）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AGENT_INSTALL_UI, LAUNCH_INSTALL_BTN, LAUNCH_INSTALL_CODEX_BTN, LAUNCH_INSTALL_GEMINI_BTN, LAUNCH_INSTALL_GROK_BTN, LAUNCH_INSTALL_MINIMAX_BTN, LAUNCH_INSTALL_PI_BTN, launchInstallOn } from '../../ui/lib/core/flags.mjs'
import { TOOL_INSTALL_TEXT, createToolInstall, installBtnKind, installRowView } from '../../ui/lib/launch/tool-install.mjs'
import { notInstalledText } from '../../ui/lib/launch/tool-status.mjs'
import { MODEL_CATALOG, modelUiRow } from '../../ui/lib/partner/partner.mjs'
import { SETTING_OPS } from '../../ui/lib/settings/settings-panel.mjs'
import { styleCss } from '../helpers/ui-css.mjs'

const rd = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const IDS = ['claude', 'codex', 'agy', 'grok', 'pi', 'mcode']
const behind = { version_state: 'behind', latest: '2.1.0' }
const view = o => installRowView({ enabled: true, toolId: 'claude', installAvail: true, updateAvail: true, installed: true, status: {}, ...o })

test('#1548 ⑤ 旗標預設關：每一家都沒有鈕（整個不渲染，不是灰掉）', () => {
  assert.deepEqual([LAUNCH_INSTALL_BTN, LAUNCH_INSTALL_CODEX_BTN, LAUNCH_INSTALL_GEMINI_BTN, LAUNCH_INSTALL_PI_BTN, LAUNCH_INSTALL_MINIMAX_BTN, LAUNCH_INSTALL_GROK_BTN], [false, false, false, false, false, false])
  for (const id of IDS) for (const installed of [true, false]) for (const status of [behind, { version_state: 'latest' }, undefined]) {
    assert.equal(installRowView({ toolId: id, installAvail: true, updateAvail: true, installed, status }), null, `${id} ${installed}`)
    assert.equal(installRowView({ enabled: false, toolId: id, installAvail: true, installed, status }), null)
  }
})

test('#6619、#6593 入口關著、還沒裝：Claude、Codex、Gemini 都請人到官網安裝；打開哪一家，哪一家才寫會下載安裝', () => {
  const catalog = JSON.parse(rd('../shared/agent-tools.catalog.json')).tools
  const shown = (vendor, install_available) => {
    const item = MODEL_CATALOG.find(m => m.id === vendor), row = catalog.find(x => x.id === (item.toolId ?? item.id))
    return notInstalledText(modelUiRow(item, { ...row, binary_found: false, install_available }).installHint, false)
  }
  const manual = { claude: /^ASN 還不能替你安裝 Claude Code，請到 Anthropic 官網照說明安裝/, codex: /^ASN 還不能替你安裝 Codex，請到 OpenAI 官網照說明安裝/, gemini: /^ASN 還不能替你安裝 agy，請到 Google Antigravity 官網照說明安裝/, pi: /^ASN 還不能替你安裝 pi，請照 pi 官網說明安裝/, minimax: /^ASN 還不能替你安裝 MiniMax Code，請到 MiniMax 官網照說明安裝/ }
  for (const windows of [true, false]) for (const [vendor, want] of Object.entries(manual)) assert.match(shown(vendor, windows), want, `${vendor} ${windows}`)
  assert.equal(modelUiRow(MODEL_CATALOG.find(m => m.id === 'codex'), undefined).installHint, '', '還沒查到之前不先下結論')
  globalThis.__smokeLaunchInstallBtn = ['codex', 'pi']
  try {
    assert.match(shown('codex', true), /^將從 OpenAI 官方網站下載/)
    assert.match(shown('pi', true), /^將從 npm 官方網站下載 pi，核對過 npm 的簽章才安裝/)
    assert.match(shown('gemini', true), manual.gemini)
    assert.match(shown('claude', true), manual.claude)
    globalThis.__smokeLaunchInstallBtn = ['claude']
    assert.match(shown('claude', true), /^將從 Anthropic 官方網站下載/)
  } finally { delete globalThis.__smokeLaunchInstallBtn }
})

test('#1548 ⑤、#6619 旗標開：Claude、Codex、Gemini、pi 沒裝＝進行安裝、有新版＝進行更新；其他狀態與 Grok 都沒有', () => {
  for (const toolId of ['claude', 'codex', 'agy', 'pi', 'mcode']) {
    for (const [o, label] of [[{ installed: false }, '進行安裝'], [{ status: behind }, '進行更新']]) {
      const v = view({ toolId, ...o })
      assert.deepEqual([v.toolId, v.label, v.showButton, v.blocked, v.note], [toolId, label, true, false, ''])
    }
  }
  for (const status of [{ version_state: 'latest' }, { version_state: 'unknown' }, undefined, { version_state: 'behind', latest: '' }]) {
    assert.equal(view({ status }), null, JSON.stringify(status))
  }
  globalThis.__smokeLaunchInstallBtn = IDS
  try {
    assert.deepEqual(IDS.filter(launchInstallOn), IDS, '每一家都有開關')
    globalThis.__smokeLaunchInstallBtn = ['codex']
    assert.deepEqual(IDS.filter(launchInstallOn), ['codex'], '只開 Codex 就只有 Codex 有鈕')
    assert.deepEqual(IDS.filter(toolId => installRowView({ toolId, installAvail: true, installed: false })), ['codex'])
  } finally { delete globalThis.__smokeLaunchInstallBtn }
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
const claudeView = (t, o) => installRowView({ enabled: true, toolId: 'claude', installAvail: true, updateAvail: true, ui: t.state, ...o })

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
  assert.equal(mid.running, TOOL_INSTALL_TEXT.runningInstall('Claude'))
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

test('#1918 pi 走 npm：確認時講的是核對 npm 的簽章，不說數位簽章；裝好照後端講的話顯示', async () => {
  const { t } = make(() => ({ ok: true, message: '已安裝 pi 1.12.0，npm 的官方簽章核對過。這台電腦還有另一份 pi', opened_login: false }))
  const piView = o => installRowView({ enabled: true, toolId: 'pi', installAvail: true, updateAvail: true, ui: t.state, ...o })
  for (const [kind, o] of [['install', { installed: false }], ['update', { installed: true, status: behind }]]) {
    t.ask({ toolId: 'pi', kind })
    const { text } = piView(o).confirm
    assert.match(text, /核對過 npm 的簽章才用這台電腦的 npm/)
    assert.doesNotMatch(text, /數位簽章/)
  }
  await t.confirm()
  assert.match(piView({ installed: true, status: { version_state: 'latest' } }).result.text, /還有另一份 pi/)
})

test('#1548 ⑤ 失敗（回 ok:false 或丟錯）：白話顯示、原文只進 log、完成後一樣重跑狀態、鈕還在可重試', async () => {
  for (const fail of [() => ({ ok: false, message: 'HTTP 503 C:\\secret\\path', opened_login: false }), () => { throw new Error('boom 0x80070005') }]) {
    const { t, calls } = make(fail)
    t.ask({ toolId: 'claude', kind: 'install' }); await t.confirm()
    const v = claudeView(t, { installed: false, status: undefined })
    assert.equal(v.result.ok, false)
    assert.equal(v.result.text, TOOL_INSTALL_TEXT.failInstall('Claude'))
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

test('#9226 MiniMax 資料庫元件放不進去、剛裝的被移除：看得到原因，還有「進行安裝」可以按；安裝和更新都一樣', async () => {
  const why = JSON.parse(rd('../shared/i18n/zh-Hant.json'))['npm.part_taken_back'].replace('{app}', 'MiniMax Code')
  for (const kind of ['install', 'update']) {
    const { t, calls } = make(() => ({ ok: false, message: why, opened_login: false }))
    t.ask({ toolId: 'mcode', kind }); await t.confirm()
    const v = installRowView({ enabled: true, toolId: 'mcode', installAvail: true, updateAvail: true, ui: t.state, installed: false, status: undefined })
    assert.deepEqual([v.showButton, v.label, v.blocked, v.result.ok, calls.refresh], [true, '進行安裝', false, false, 1], kind)
    assert.ok(v.result.text.includes(why), v.result.text)
  }
})

test('#1548 ⑤ 接線：命令名、動作登記、不動 AGENT_INSTALL_UI、窄版按鈕靠右', () => {
  for (const op of ['launch-install-ask', 'launch-install-yes', 'launch-install-no']) assert.ok(SETTING_OPS.includes(op), op)
  assert.match(rd('ui/lib/core/tauri.mjs'), /cliInstall: toolId => invoke\('ai_cli_install', \{ toolId \}\)/)
  assert.match(rd('ui/lib/core/flags.mjs'), /globalThis\.__smokeLaunchInstallBtn\?\.includes/, '冒煙掛勾只在 flags.mjs 讀')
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
  assert.equal(done.t.state.text, TOOL_INSTALL_TEXT.doneUpdate('Claude'), '已登入略過登入終端機時只寫更新完成')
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

test('#6619 四段文字都是按的那一家的名字，沒有殘留 Claude', async () => {
  for (const [toolId, name] of [['codex', 'Codex'], ['agy', 'Gemini']]) for (const kind of ['install', 'update']) for (const r of [{ ok: true, opened_login: false, login_manual: true }, { ok: false, message: '' }]) {
    const { t } = make(() => r)
    const row = () => installRowView({ enabled: true, toolId, installAvail: true, updateAvail: true, installed: kind === 'update', status: behind, ui: t.state })
    t.ask({ toolId, kind })
    const seen = [row().confirm.text]
    const p = t.confirm()
    seen.push(row().running)
    await p
    seen.push(row().result.text)
    for (const s of seen) { assert.ok(s.includes(name), s); assert.ok(!s.includes('Claude'), s) }
  }
})

test('#6619 沒裝好時看得到後端給的白話原因；看不懂的原文只進記錄', async () => {
  const why = '無法換上新的 agy（可能正在執行，請先關掉用到 Gemini 的夥伴再試）'
  for (const fail of [() => ({ ok: false, message: why }), () => { throw new Error(why) }]) {
    const { t, calls } = make(fail)
    t.ask({ toolId: 'agy', kind: 'update' }); await t.confirm()
    assert.equal(t.state.text, TOOL_INSTALL_TEXT.failWhy(true, 'Gemini', why))
    assert.match(JSON.stringify(calls.log), /請先關掉/)
  }
})

test('#6619 一家在裝的時候，另外兩家的鈕變灰、寫正在處理哪一家；好了就恢復', async () => {
  let release
  const { t } = make(() => new Promise(r => { release = () => r({ ok: true }) }))
  const row = toolId => installRowView({ enabled: true, toolId, installAvail: true, updateAvail: true, installed: false, ui: t.state })
  t.ask({ toolId: 'codex', kind: 'install' })
  assert.equal(row('claude').blocked, false, '還在確認，沒有開始裝')
  const p = t.confirm()
  for (const id of ['claude', 'agy']) assert.deepEqual([row(id).showButton, row(id).blocked, row(id).note], [true, true, TOOL_INSTALL_TEXT.busyOther('Codex')], id)
  assert.equal(row('codex').blocked, false)
  release(); await p
  assert.deepEqual([row('claude').blocked, row('claude').note], [false, ''])
})

test('#6619 不是 ASN 裝的那一份有新版：不給鈕，寫請用原本的方式更新；是最新版就不多話', () => {
  const row = o => installRowView({ enabled: true, toolId: 'codex', installAvail: true, updateAvail: false, installed: true, status: behind, ...o })
  assert.deepEqual([row().showButton, row().note], [false, TOOL_INSTALL_TEXT.notOurs('Codex')])
  assert.equal(row({ status: { version_state: 'latest' } }), null)
  assert.equal(row({ enabled: false }), null)
})
