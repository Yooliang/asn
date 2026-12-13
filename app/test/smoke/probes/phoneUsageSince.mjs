import { SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { PID } from '../smoke-codes.mjs'
import { phoneCommands } from './phoneShell.mjs'

const SINCE_AT = '2026-12-13T01:00:00.000Z'
const ROSTER = Object.freeze([
  { id: 'P', agents: [] },
  { id: 'M1', name: '辦公室電腦', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo', partner_id: PID('M1', 'demo'), usage: { here: 5200, before: 800, total: 6000 } }] },
])

export const phoneUsageSinceProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const row = () => [...document.querySelectorAll('.shell > .list-pane .buddy:not(.term-buddy)')].find(b => shown(b) && b.textContent.includes('demo'));
  if (!await until(() => !!row())) return { ok: false, why: '名單沒有夥伴列' };
  row().click();
  const bar = () => [...document.querySelectorAll('.chat-area .usage-bar.is-phone')].find(shown);
  if (!await until(() => !!bar())) return { ok: false, why: '對話頁沒有用量列' };
  await sleep(300);
  bar().click();
  const button = () => [...document.querySelectorAll('.usage-sheet-since-btn')].find(shown);
  if (!await until(() => !!button())) return { ok: false, why: '點用量列沒有開出明細' };
  await sleep(400);
  const sent = () => (globalThis.__smokeCalls || []).filter(c => c[0] === 'android_partner_usage_since');
  button().click();
  await sleep(600);
  if (sent().length) return { ok: false, why: '第一下就送出了，沒有先確認' };
  button().click();
  await until(() => sent().length > 0, 30);
  const said = [...document.querySelectorAll('.usage-sheet')].filter(shown).map(e => e.textContent).join(' ');
  if (!sent().length) return { ok: false, why: '沒有送出手機的重新起算指令；畫面：' + said.replace(/\\s+/g, ' ').slice(0, 160) + '；叫了手機沒有的指令：' + [...new Set(globalThis.__smokeMissing || [])].join('、') };
  if (said.includes('請先更新')) return { ok: false, why: '送出後畫面還叫人先更新' };
  const body = (sent()[0][1] || {}).body || {};
  if (body.partner_id !== ${JSON.stringify(PID('M1', 'demo'))} || body.node !== 'M1') return { ok: false, why: '送出的夥伴不對：' + JSON.stringify(body) };
  return { ok: true, why: '' };
  } catch (e) { return { ok: false, why: String(e && e.stack || e) } }
})()`

export default {
  key: 'phoneUsageSince',
  kind: '手機清單頁的用量重新起算',
  source: phoneUsageSinceProbeSource,
  table: s => (s.probe?.phoneUsageSince ? { __phoneShell: true, __only: phoneCommands(), relay_list: { members: ROSTER }, android_partner_usage_since: { ok: true, since_at: SINCE_AT, since_total: 0 } } : undefined),
  scenarios: [{ name: 'list-phone-usage-since-360', shot: 'list-phone-usage-since-360.png', page: 'pages/list/list.html', width: 360, height: 760, state: { signedIn: true, partnerTab: true }, ready: '#app.win .shell.merged', probe: { phoneUsageSince: true } }],
}
