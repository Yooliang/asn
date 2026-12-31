import { NO_SCROLL_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { settingMe, storeWithMe } from '../smoke-me.mjs'
import { phoneCommands } from './phoneShell.mjs'

const AWAY = ['away', 'phone', 'failed']
const SAYS = { phone: '到那台的 設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」', failed: '讀不到這台電腦的回報' }

const source = probe => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const W = window.innerWidth;
  ${NO_SCROLL_JS}
  const until = async (f, n = 60) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(100) } return !!f() };
  const all = (q, root = document) => [...root.querySelectorAll(q)].filter(shown);
  const away = ${AWAY.includes(probe.piLogins)}, says = ${JSON.stringify(SAYS[probe.piLogins] ?? '')};
  if (${probe.piLogins === 'phone'}) {
    const tab = () => all('.m-set-list .m-row-btn').find(b => b.querySelector('b')?.textContent.trim() === '設備');
    if (!await until(tab)) return { ok: false, why: '手機的設定清單沒有「設備」' };
    tab().click();
  }
  const detail = () => all('button').filter(b => b.textContent.trim() === '詳情')[away ? 1 : 0];
  if (!await until(detail)) return { ok: false, why: '那一列沒有「詳情」' };
  detail().click();
  if (!await until(() => all('.dv-auth-tab')[0])) return { ok: false, why: '這台的細部頁沒有「授權」' };
  all('.dv-auth-tab')[0].click();
  const box = () => all('[data-vendor="pi"]')[0];
  if (${probe.piLogins === 'none'}) {
    if (!await until(() => all('[data-vendor]')[0])) return { ok: false, why: '授權分頁沒有打開' };
    await sleep(500);
    if (box()) return { ok: false, why: '這台沒裝 pi，不該有這一塊' };
    return { ok: true };
  }
  if (says) {
    if (!await until(() => box()?.textContent.includes(says))) return { ok: false, why: '別台的授權分頁沒有寫「' + says + '」：' + (box()?.textContent ?? '沒有這一塊').slice(0, 160) };
    if (all('[data-provider]', box())[0]?.dataset.state !== 'lost' || all('button', box())[0]) return { ok: false, why: '失效的那家要列出來，而且別台只能看：' + box().textContent };
    if (!noScroll()) return { ok: false, why: '出現橫向捲動' };
    return { ok: true };
  }
  if (away) {
    if (!await until(() => box() && all('[data-provider]', box()).length === 2)) return { ok: false, why: '別台的授權分頁沒有兩列 pi 登入：' + (box()?.textContent ?? '沒有這一塊').slice(0, 120) };
    if (all('[data-provider]', box())[0].dataset.state !== 'lost' || all('button', box())[0]) return { ok: false, why: '失效的那家應該排第一，而且別台只能看：' + box().textContent };
    box().scrollIntoView({ block: 'center' });
    if (!noScroll()) return { ok: false, why: '出現橫向捲動' };
    return { ok: true };
  }
  if (!await until(() => box() && all('[data-provider]', box()).length === 7)) return { ok: false, why: '授權分頁沒有七列 pi 登入：' + (box()?.textContent ?? '沒有這一塊').slice(0, 120) };
  const row = p => box().querySelector('[data-provider="' + p + '"]');
  if (all('[data-provider]', box())[0] !== row('anthropic') || row('anthropic').dataset.state !== 'lost') return { ok: false, why: '失效的那家應該排第一' };
  if (!row('anthropic').textContent.includes('小派')) return { ok: false, why: '失效的那家沒有寫哪一位夥伴在用：' + row('anthropic').textContent };
  if (row('deepseek').querySelector('button')) return { ok: false, why: '已登入的不該有按鈕' };
  row('xai').querySelector('button').click();
  if (!await until(() => row('xai').textContent.includes('/login'))) return { ok: false, why: '開視窗之後沒有教他打什麼：' + row('xai').textContent };
  row('xai').scrollIntoView({ block: 'center' });
  const wide = all('[data-provider]', box()).find(r => r.getBoundingClientRect().right > W + 1);
  if (wide) return { ok: false, why: '這一列超出視窗：' + wide.dataset.provider };
  if (!noScroll()) return { ok: false, why: '出現橫向捲動' };
  ${OK_CATCH_END_JS}`

const STATES = { anthropic: 'ready', 'openai-codex': 'ready', openai: 'not_ready', xai: 'not_ready', google: 'not_ready', deepseek: 'ready', minimax: 'not_ready', qwen: 'missing' }
const SELF = 'P'
const OFFICE = { machines: [{ node: 'Q', platform: 'windows', online: true, launcher: { profiles: [{ id: 'pi' }], cwd_allow: [], pi_models: [{ provider: 'anthropic', model: 'claude-opus-5' }, { provider: 'deepseek', model: 'deepseek-chat' }] } }] }
const CLOSED = { machines: [{ node: 'Q', platform: 'windows', online: true, launcher: null, launch_closed_reason: SAYS.phone }] }
const PI_PARTNER = { name: '小派', engine: 'pi', model: 'anthropic/claude-opus-5', status: 'login-required', kind: 'interactive', receivable: true }
const at = (name, extra) => ({ name, page: 'pages/list/list.html', state: { signedIn: true, devicesPage: true, piLogins: true }, ready: '#app.win .dv-set', probe: { piLogins: true }, shot: `${name}.png`, ...extra })

export default {
  key: 'piLogins',
  kind: '授權分頁的 pi 登入檢查',
  source,
  scenarios: [at('list-pi-logins', { width: 1000, height: 1000 }), at('list-pi-logins-narrow', { width: 390, height: 1000 }), at('list-pi-logins-none', { width: 1000, height: 1000, probe: { piLogins: 'none' } }), at('list-pi-logins-away-narrow', { width: 390, height: 1000, probe: { piLogins: 'away' } }),
    at('list-pi-logins-away-failed', { width: 1000, height: 1000, probe: { piLogins: 'failed' } }), at('list-pi-logins-away-phone', { width: 412, height: 1000, phone: true, ready: '#app.win .list-pane .m-set-list .m-row-btn', probe: { piLogins: 'phone' } })],
  table: (scenario, t) => {
    if (!scenario.state?.piLogins) return undefined
    const kind = scenario.probe.piLogins, away = AWAY.includes(kind)
    const pi = kind !== 'none'
    return {
      store_load: storeWithMe(t, kind === 'phone' ? { navTab: 'me' } : settingMe('devices')), relay_list: { members: away ? [{ id: SELF, agents: [] }, { id: 'Q', name: '辦公室', agents: [PI_PARTNER] }] : [{ id: SELF, agents: [PI_PARTNER] }] },
      ...(kind === 'away' ? { relay_launchers: OFFICE } : kind === 'failed' ? { __fail: { relay_launchers: '連線逾時，請稍後再試' } } : kind === 'phone' ? { __phoneShell: true, __only: phoneCommands(), android_launchers: CLOSED } : {}),
      pi_setup_status: { pi, ext: pi, installed: true, stale: 0 }, ai_cli_login: { ok: true },
      pi_providers: Object.entries(STATES).map(([provider, state]) => ({ provider, state })),
    }
  },
}
