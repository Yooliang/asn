import { LAUNCH_SET_STATUS, LAUNCH_SET_TOOLS } from './launchSet.mjs'
import { AT_JS, CALLS_JS, GO_VENDOR_JS, NO_LAUNCH_BOX_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS, VIS_JS, pollJs, realJs } from '../smoke-probe-js.mjs'
import { settingMe, storeWithMe } from '../smoke-me.mjs'
import { TOOL_INSTALL_TEXT, installToolName } from '../../../ui/lib/launch/tool-install.mjs'
import { advancedCliName } from '../../../ui/lib/settings/advanced.mjs'

const ME = settingMe('advanced:claude')
const PAGE_TOOL = Object.freeze({ claude: 'claude', codex: 'codex', gemini: 'agy', grok: 'grok', pi: 'pi' })
const FLAGGED = Object.freeze(['claude', 'codex', 'gemini'])
const LATEST = '2.1.0'
const FROM = Object.freeze({ claude: 'Anthropic 官方網站下載 Claude Code', codex: 'OpenAI 官方網站下載 Codex', agy: 'Google 官方來源下載 Gemini' })
const every = (list, o) => list.map(t => ({ ...t, ...o }))
const only = (list, toolId, o) => list.map(t => (t.id === toolId ? { ...t, ...o } : t))
const tools = mode => ({ ...LAUNCH_SET_TOOLS, tools: LAUNCH_SET_TOOLS.tools.map(t => ({ ...t, install_available: true, ...(mode === 'install' ? { binary_found: false, version: '', update_available: false, install_blurb: FROM[t.id] ? `將從 ${FROM[t.id]}，比對檔案雜湊、驗過數位簽章後才安裝。` : '' } : { binary_found: true, version: '2.0.31', update_available: true }) })) })
const status = mode => ({ ...LAUNCH_SET_STATUS, tools: every(LAUNCH_SET_STATUS.tools, mode === 'install' ? { installed: false, version: '', version_state: 'unknown', latest: '' } : { installed: true, version: '2.0.31', version_state: 'behind', latest: LATEST }) })
const toolsAfter = (mode, toolId) => ({ ...tools(mode), tools: only(tools(mode).tools, toolId, { binary_found: true, version: LATEST, update_available: true }) })
const statusAfter = (mode, toolId) => ({ ...status(mode), tools: only(status(mode).tools, toolId, { installed: true, version: LATEST, version_state: 'latest', latest: '' }) })
const wantOf = ({ mode, end, page, on }) => {
  const T = TOOL_INSTALL_TEXT, toolId = PAGE_TOOL[page], name = installToolName(toolId), upd = mode === 'update'
  const lines = (upd ? [T.confirmUpdate, T.runningUpdate, T.doneUpdate, T.failUpdate] : [T.confirmInstall, T.runningInstall, T.doneInstall, T.failInstall]).map(f => f(name))
  const rivals = Object.values(PAGE_TOOL).filter(id => id !== toolId).map(installToolName)
  const [ask, running, done, fail] = lines
  return {
    ask, running, done, fail, wrong: lines.filter(t => !t.includes(name) || rivals.some(x => t.includes(x))).join('｜'),
    mode, end, page, toolId, name, latest: LATEST, cli: advancedCliName(page),
    others: Object.keys(PAGE_TOOL).filter(k => k !== page).map(k => ({ page: k, button: on.includes(k) })),
    label: upd ? T.update : T.install, yes: upd ? T.yesUpdate : T.yesInstall, no: T.no,
    toolsAfter: toolsAfter(mode, toolId), statusAfter: statusAfter(mode, toolId),
  }
}

export const launchInstallProbeSource = ({ mode = 'install', end = 'idle', page = 'claude', on = end === 'off' ? [] : [page] } = {}) => `(async () => {
  try {
  ${SLEEP_JS}
  const want = ${JSON.stringify(wantOf({ mode, end, page, on }))};
  if (want.wrong) return { ok: false, why: '句子沒有只寫 ' + want.name + '：' + want.wrong };
  ${VIS_JS}
  ${AT_JS}
  ${realJs(300)}
  ${pollJs('waitFor', 60)}
  ${CALLS_JS}
  ${GO_VENDOR_JS}
  if (!(await waitFor(() => document.querySelector('.launch-set .asn-row')))) return { ok: false, why: '打開存著的進階設定 Claude 頁，找不到工具狀態' };
  const loaded = b => { const r = [...b.querySelectorAll('.asn-row')]; return r.length === 1 && !b.textContent.includes('檢查中') && r[0].querySelector(want.mode === 'update' ? '.launch-latest' : '.launch-state') ? r[0] : null };
  const hasBtn = b => !!b.querySelector('.launch-act, .launch-install-box') || /進行安裝|進行更新/.test(b.textContent);
  for (const o of want.others) {
    const other = await goVendor(o.page);
    if (!other) return { ok: false, why: '進階設定「' + o.page + '」那一頁找不到工具狀態' };
    if (!(await waitFor(() => loaded(other)))) return { ok: false, why: o.page + ' 的工具狀態沒有載入：' + other.textContent.trim() };
    if (hasBtn(other) !== o.button) return { ok: false, why: o.page + (o.button ? ' 的旗標開著，該有' : ' 不該有') + '進行安裝／進行更新鈕：' + other.textContent.trim() };
    if (want.mode === 'install' && !o.button && ['codex', 'gemini'].includes(o.page) && (!other.textContent.includes('官網') || other.textContent.includes('將從'))) return { ok: false, why: o.page + ' 的旗標關著，沒裝時要請人到官網安裝：' + other.textContent.trim() };
    if (o.button && [...other.querySelectorAll('button.launch-act')].filter(vis).map(x => x.textContent.trim()).join('｜') !== want.label) return { ok: false, why: o.page + ' 該剛好一顆「' + want.label + '」：' + other.textContent.trim() };
  }
  const box = await goVendor(want.page);
  ${NO_LAUNCH_BOX_GUARD_JS}
  if (want.end === 'off') {
    if (!(await waitFor(() => loaded(box)))) return { ok: false, why: '工具狀態沒有載入：' + box.textContent.trim() };
    if (hasBtn(box)) return { ok: false, why: '旗標關著時 ' + want.name + ' 也不該有進行安裝／進行更新鈕：' + box.textContent.trim() };
    return { ok: true, why: '' };
  }
  const rows = await waitFor(() => { const r = [...box.querySelectorAll('.asn-row')]; return r.length === 1 && r[0].querySelector('.launch-act') ? r : null });
  if (!rows) return { ok: false, why: '工具狀態沒有載入：' + [...box.querySelectorAll('.asn-row')].map(l => l.textContent.trim()).join('｜') };
  const btnOf = li => li && [...li.querySelectorAll('button.launch-act')].find(vis);
  const row = rows[0];
  if (!box.querySelector('.asn-sec-title').textContent.includes(want.cli)) return { ok: false, why: want.name + ' 那一頁的工具不是 ' + want.cli + '：' + row.textContent.trim() };
  const b = await waitFor(() => btnOf(row));
  if (!b || b.textContent.trim() !== want.label) return { ok: false, why: want.name + ' 那一列要有「' + want.label + '」：' + row.textContent.trim() };
  if (box.querySelectorAll('button.launch-act').length !== 1) return { ok: false, why: '整頁只該有一顆進行安裝／更新鈕' };
  const edge = (el, outer, slack) => Math.abs(outer.getBoundingClientRect().right - el.getBoundingClientRect().right) <= slack;
  if (!edge(b, row, 8)) return { ok: false, why: '進行安裝／更新鈕沒有靠右' };
  b.scrollIntoView({ block: 'center' }); await sleep(150);
  await real({ click: at(b) });
  const note = await waitFor(() => [...row.querySelectorAll('.launch-install-box')].find(e => vis(e) && e.textContent.includes(want.ask)), 30);
  if (!note) return { ok: false, why: '按下去沒有在原位跳出確認說明：' + row.textContent.trim() };
  if (btnOf(row)) return { ok: false, why: '確認時進行安裝／更新鈕應先收起' };
  const btns = [...note.querySelectorAll('button')].filter(vis);
  if (btns.map(x => x.textContent.trim()).join('｜') !== want.no + '｜' + want.yes) return { ok: false, why: '確認的兩顆鈕不對：' + btns.map(x => x.textContent.trim()).join('｜') };
  if (!btns.every(x => edge(x, note, 8) || x.getBoundingClientRect().right <= note.getBoundingClientRect().right)) return { ok: false, why: '確認的鈕沒有在右邊' };
  if (calls('ai_cli_install').length) return { ok: false, why: '還沒同意就呼叫了安裝' };
  if (want.end === 'idle') {
    await real({ click: at(btns[0]) });
    if (!(await waitFor(() => btnOf(row) && !row.querySelector('.launch-install-box'), 30))) return { ok: false, why: '按「先不要」後應回到只有一顆鈕' };
    if (calls('ai_cli_install').length) return { ok: false, why: '按「先不要」不該呼叫安裝' };
    return { ok: true, why: '' };
  }
  if (want.end === 'ok') globalThis.__smokeOverride = { ai_cli_detect: want.toolsAfter, ai_cli_status: want.statusAfter };
  const s0 = calls('ai_cli_status').length;
  await real({ click: at(btns[1]) });
  const inst = await waitFor(() => calls('ai_cli_install').length === 1 ? calls('ai_cli_install')[0] : null, 30);
  if (!inst || inst[1].toolId !== want.toolId) return { ok: false, why: '同意後要呼叫一次 ai_cli_install，toolId=' + want.toolId + '：' + JSON.stringify(calls('ai_cli_install')) };
  if (want.end === 'running') {
    const run = await waitFor(() => [...row.querySelectorAll('.launch-install-box')].find(e => vis(e) && e.textContent.includes(want.running)), 30);
    if (!run) return { ok: false, why: '進行中沒有在原位寫「' + want.running + '」：' + row.textContent.trim() };
    if (btnOf(row) || row.querySelector('.launch-install-box button')) return { ok: false, why: '進行中不該有鈕' };
    if (document.querySelector('.dlg, [role="dialog"], .modal')) return { ok: false, why: '進行中不該跳框' };
    return { ok: true, why: '' };
  }
  const word = want.end === 'ok' ? want.done : want.fail;
  const res = await waitFor(() => [...row.querySelectorAll('.launch-install-box')].find(e => vis(e) && e.textContent.includes(word)), 40);
  if (!res) return { ok: false, why: '沒有在原位看到結果「' + word + '」：' + row.textContent.trim() };
  if (/ENOENT|boom|0x8|HTTP|secret/.test(row.textContent)) return { ok: false, why: '結果不該露出原文：' + row.textContent.trim() };
  if (!(await waitFor(() => calls('ai_cli_status').length > s0 && calls('ai_cli_status')[calls('ai_cli_status').length - 1][1].force === true, 30))) return { ok: false, why: '完成後沒有自動重跑狀態檢查（force:true）' };
  if (want.end === 'ok') {
    if (!(await waitFor(() => !btnOf(row) && row.textContent.includes('已是最新版') && row.textContent.includes(want.latest), 40))) return { ok: false, why: '裝好重查後鈕應消失、狀態變成已是最新版 ' + want.latest + '：' + row.textContent.trim() };
  } else if (!btnOf(row) || btnOf(row).textContent.trim() !== want.label) return { ok: false, why: '失敗後鈕應還在、可以再按：' + row.textContent.trim() };
  ${OK_CATCH_END_JS}`

const scene = (name, o, width = 900, skin = '') => ({ name, page: 'pages/list/list.html', width, height: 760, state: { signedIn: true, launchInstall: o, ...(skin ? { skin } : {}) }, ready: '#app.win .panel-set', probe: { launchInstall: o }, shot: `${name}.png` })
const claudeScene = (name, mode, end, ...rest) => scene(name, { mode, end }, ...rest)

export default {
  key: 'launchInstall',
  kind: '進階設定各家那一列的進行安裝／進行更新檢查',
  source: probe => launchInstallProbeSource(probe.launchInstall),
  scenarios: [
    claudeScene('list-launch-install-idle', 'install', 'idle'), claudeScene('list-launch-update-idle', 'update', 'idle'),
    claudeScene('list-launch-install-ok', 'install', 'ok'), claudeScene('list-launch-update-ok', 'update', 'ok'),
    claudeScene('list-launch-install-fail', 'install', 'fail'), claudeScene('list-launch-install-running', 'install', 'running'),
    claudeScene('list-launch-install-idle-narrow', 'install', 'idle', 420), claudeScene('list-launch-update-idle-narrow', 'update', 'idle', 420),
    claudeScene('list-launch-install-off', 'install', 'off'), claudeScene('list-launch-update-off', 'update', 'off'),
    claudeScene('list-launch-install-fail-narrow', 'install', 'fail', 420), claudeScene('list-launch-install-idle-modern', 'install', 'idle', 900, 'modern'), claudeScene('list-launch-install-idle-line-narrow', 'install', 'idle', 420, 'line'),
    ...['codex', 'gemini'].flatMap(page => [['install', 'idle'], ['install', 'ok'], ['update', 'idle']].map(([mode, end]) => scene(`list-launch-${mode}-${end}-${page}`, { mode, end, page }))),
    scene('list-launch-install-all', { mode: 'install', end: 'idle', page: 'codex', on: FLAGGED }),
  ],
  table: (scenario, t) => {
    const k = scenario.state?.launchInstall
    if (!k) return undefined
    const o = {
      __launchInstallBtn: (k.on ?? (k.end === 'off' ? [] : [k.page ?? 'claude'])).map(x => PAGE_TOOL[x]),
      ai_cli_detect: tools(k.mode), ai_cli_status: status(k.mode), pi_setup_status: { pi: true, ext: true, installed: true, stale: false },
      claude_mod_report: { state: 'installed', version: '1.2.3' },
      launch_prefs_get: { maxPerHour: 6, maxPerHourEffective: 3, cwdAllow: ['D:\\work'], recentCwd: [] },
      store_load: storeWithMe(t, ME),
      ai_cli_install: { ok: true, message: 'fake', opened_login: false },
    }
    if (k.end === 'fail') { o.__fail = { ai_cli_install: 'boom ENOENT 0x80070005 HTTP 503 D:\\work\\secret' } }
    if (k.end === 'running') o.__hang = ['ai_cli_install']
    return o
  },
}
