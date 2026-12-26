import { LIST_SHOWN_JS, NO_SCROLL_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { TOOL } from '../smoke-launch.mjs'
import { storeWithMe } from '../smoke-me.mjs'

export const NARROW_INSTALL_TOOLS = { checked_at: '0', tools: ['claude', 'codex', 'agy', 'grok', 'pi'].map(id => (id === 'claude' ? { ...TOOL(id, false), install_available: true } : TOOL(id, false))) }

const source = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const W = window.innerWidth;
  ${NO_SCROLL_JS}
  const until = async (f, n = 80) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(100) } return !!f() };
  const list = () => document.querySelector('.shell > .list-pane');
  const card = () => [...document.querySelectorAll('.list-pane .ng-card')].find(shown);
  const installBtn = () => card() && [...card().querySelectorAll('.ng-row[data-vendor="claude"] .ng-btn')].find(b => shown(b) && b.textContent.trim() === '安裝並登入');
  const host = () => list() && list().querySelector('.nf-host');
  localStorage.removeItem('asnNewComputerGuideHidden');
  if (!await until(() => !!card())) {
    const top = document.querySelector('.ttab-partners, .list-pane .m-tabs button[data-tab="partners"]');
    if (top) top.click();
  }
  if (!await until(() => !!card())) return { ok: false, why: '窄版看不到新手引導卡' };
  if (!await until(() => !!installBtn())) return { ok: false, why: '引導卡 Claude 那一列沒有「安裝並登入」：' + (card()?.textContent ?? '').trim().slice(0, 160) };
  if (!noScroll()) return { ok: false, why: '引導卡那一頁就有橫向捲動' };
  installBtn().click();
  if (!await until(() => shown(host()) && host().getAttribute('data-kind') === 'acct')) return { ok: false, why: '按「安裝並登入」應在名單欄內開設備內頁' };
  if (!listShown(list())) return { ok: false, why: '開內頁後名單欄不見了' };
  if (document.querySelector('.chat-stack .set-pane')) return { ok: false, why: '窄視窗不該打開右邊窗格' };
  if (!noScroll()) return { ok: false, why: '設備內頁出現橫向捲動' };
  const back = host().querySelector('.m-head button[aria-label="返回"]');
  if (!back) return { ok: false, why: '設備內頁沒有返回鈕' };
  back.click();
  if (!await until(() => !host() && !!card())) return { ok: false, why: '按返回應回到有引導卡的名單' };
  if (document.querySelector('.chat-stack .set-pane')) return { ok: false, why: '返回後不該留下右邊窗格' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'narrowInstallGoto',
  kind: '電腦窄版引導卡「安裝並登入」走名單欄內頁檢查',
  source,
  scenarios: [{
    name: 'list-narrow-guide-install', page: 'pages/list/list.html', width: 360, height: 760,
    state: { signedIn: true, narrowInstall: true }, ready: '#app.win',
    probe: { narrowInstallGoto: true }, shot: 'list-narrow-guide-install.png',
  }],
  table: (scenario, t) => (scenario.state?.narrowInstall
    ? { store_load: storeWithMe(t, { winMode: 'merged' }), __agentInstallUi: true, ai_cli_detect: NARROW_INSTALL_TOOLS, open_link: null, ai_cli_login: null, grok_accounts_list: [], launch_cwd_candidates: [], agent_setup_remote_allow_get: false, agent_setup_plan: '安裝 Claude Code' }
    : undefined),
}
