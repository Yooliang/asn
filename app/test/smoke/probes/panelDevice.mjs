import { OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'
import { buildDeviceTree } from '../../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../../ui/lib/device/device-buddies.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const friend = (node, name, o = {}) => ({ id: node + '/' + name, node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, ...o })
const FRIENDS = [friend('Q', '甲', { lastAt: 3 }), friend('Q', '乙', { lastAt: 2 }), friend('H', '本機的')]
const tree = list => withDeviceBuddies(buildDeviceTree({
  friends: list, nodeOrder: ['H', 'Q'], selfNode: 'H', now: NOW, version: '0.3.19',
  machines: { H: { platform: 'windows' }, Q: { platform: 'windows' } },
  asn: { Q: [{ version: '0.3.17', status: 'online' }] },
  nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW } },
}), { friends: list, selfNode: 'H' })
const QUOTA = { grokInstalled: false, grok: false, agy: false, extra: false, extraDirs: [], extraRefresh: false, confirm: '', busy: false, minimaxSupported: false, minimax: [], msg: '', status: {} }
const KNOWN = { peers: [{ node: 'Q', label: 'Q', fingerprint: 'aabbccddeeff00112233445566778899', firstSeenMs: Date.parse('2026-11-09T12:00:00+08:00'), loginOk: false }], ownFp: '00112233445566778899aabbccddeeff' }
const snapshot = list => ({ devices: tree(list), accounts: { allowSwitch: true, msg: '' }, quotaReaders: QUOTA, known: KNOWN, version: '0.3.19', remoteUpdates: { mine: { Q: null }, errs: {}, unread: false } })

export const panelDeviceProbeSource = ({ skin = 'aero' } = {}) => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  const waitFor = async fn => { for (let i = 0; i < 80; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const fire = (event, payload) => { for (const fn of ((globalThis.__smokeListeners || {})[event] || [])) fn({ event, payload: JSON.parse(JSON.stringify(payload)) }) };
  const calls = cmd => (globalThis.__smokeCalls || []).filter(c => c[0] === cmd);
  const sent = [];
  const ev = globalThis.__TAURI__.event, rawEmit = ev.emit;
  ev.emit = async (name, payload) => { sent.push([name, payload]); return rawEmit(name, payload) };
  const fail = why => ({ ok: false, why });
  const base = () => document.getElementById('narrow-phone-css');
  const row = () => [...document.querySelectorAll('li[data-dev="Q"] button')].find(b => b.textContent.trim() === '詳情');
  const node = () => [...document.querySelectorAll('.m-dv-node')].find(vis);
  const body = () => (node()?.innerText ?? '').replace(/\\s+/g, ' ');
  const SNAP = ${JSON.stringify(snapshot(FRIENDS))};
  const SNAP_GONE = ${JSON.stringify({ ...snapshot(FRIENDS), devices: snapshot(FRIENDS).devices.filter(d => d.key !== 'Q') })};
  for (const n of ['asn:panel', 'asn:settings', 'asn:state', 'asn:avatars', 'asn:skin']) if (!(await waitFor(() => (globalThis.__smokeListeners || {})[n]?.length))) return fail('設定視窗沒有訂 ' + n);
  fire('asn:skin', ${JSON.stringify(skin)});
  fire('asn:state', { selfNode: 'H', windowName: 'demo' });
  fire('asn:avatars', {});
  fire('asn:settings', SNAP);
  fire('asn:panel', { kind: 'setting', key: 'notify' });
  const toggle = await waitFor(() => [...document.querySelectorAll('.asn-toggle')].find(vis));
  const box = toggle?.getBoundingClientRect(), line = toggle?.closest('.asn-row')?.getBoundingClientRect();
  if (!box || box.width < 24 || box.height < 16) return fail('設定視窗的開關看不到（#7187）：' + (box ? Math.round(box.width) + '×' + Math.round(box.height) : '沒有開關'));
  if (box.right < line.right - 24) return fail('設定視窗的開關沒有靠右（#7187）：' + Math.round(box.right) + ' 對 ' + Math.round(line.right));
  fire('asn:panel', { kind: 'setting', key: 'devices' });
  fire('asn:settings', SNAP);
  if (!(await waitFor(() => vis(row())))) return fail('設備列表沒有出現');
  if (base()?.media !== 'not all') return fail('還在列表時手機樣式不該開：' + base()?.media);
  if (document.getElementById('narrow-phone-page-css')) return fail('設定視窗不該有頁面層級的手機樣式連結');
  const open = async () => { row().click(); return waitFor(() => node()) };
  if (!(await open())) return fail('點設備列沒有進到詳情');
  if (base().media !== 'all') return fail('看詳情時要開手機樣式：' + base().media);
  const head = node().querySelector(':scope > .dv-dev-h');
  if (!head || !vis(head.querySelector('.dv-back'))) return fail('詳情最上面要有返回鈕的頁頭');
  const back = head.querySelector('.dv-back').getBoundingClientRect();
  if (back.width < 24 || back.height < 24) return fail('返回鈕太小：' + Math.round(back.width) + '×' + Math.round(back.height));
  if (!head.textContent.includes(SNAP.devices.find(d => d.key === 'Q').identity.title)) return fail('頁頭要寫那台的名字：' + head.textContent);
  const buddies = [...node().querySelectorAll('.m-group .m-buddy')].filter(vis);
  if (buddies.length !== 2) return fail('夥伴列要有 2 位，實際 ' + buddies.length);
  if (!(await waitFor(() => body().includes('有新版 0.3.19')))) return fail('版本區沒有寫「有新版 0.3.19」：' + body());
  if (!body().includes('0.3.17')) return fail('版本區要寫那台現在的版本 0.3.17：' + body());
  const upd = [...node().querySelectorAll('button')].find(b => vis(b) && b.textContent.trim() === '更新');
  if (!upd) return fail('版本區沒有「更新」鈕：' + body());
  if (document.documentElement.scrollWidth > innerWidth + 1) return fail('詳情撐出橫向捲動：' + document.documentElement.scrollWidth + ' 對 ' + innerWidth);
  const nr = node().getBoundingClientRect();
  if (nr.right > innerWidth + 1 || nr.left < -1) return fail('詳情超出視窗：' + Math.round(nr.left) + '~' + Math.round(nr.right) + ' 對 ' + innerWidth);
  upd.click();
  const asked = () => sent.filter(s => s[0] === 'asn:cmd' && s[1]?.op === 'remote-update');
  if (!(await waitFor(() => asked().length === 1))) return fail('按「更新」沒有請名單送出遠端更新');
  if (asked()[0][1].node !== 'Q') return fail('更新要送給那一台 Q：' + JSON.stringify(asked()[0]));
  if (calls('update_remote_request').length) return fail('設定視窗不該自己再送一次');
  const buddy = buddies[0];
  buddy.click();
  if (!(await waitFor(() => sent.some(s => s[0] === 'asn:cmd' && s[1]?.op === 'open-chat')))) return fail('點夥伴沒有請樞紐開對話：' + JSON.stringify(sent.map(s => s[0])));
  if (sent.find(s => s[0] === 'asn:cmd' && s[1]?.op === 'open-chat')[1].id !== 'Q/甲') return fail('開的不是點的那位：' + JSON.stringify(sent.find(s => s[0] === 'asn:cmd' && s[1]?.op === 'open-chat')));
  head.querySelector('.dv-back').click();
  if (!(await waitFor(() => !node() && vis(row())))) return fail('按返回沒有回到設備列表');
  if (base().media !== 'not all') return fail('回到列表後手機樣式要收掉：' + base().media);
  if (!(await open())) return fail('返回後再選一台沒有進到詳情');
  fire('asn:settings', SNAP_GONE);
  if (!(await waitFor(() => !node()))) return fail('正在看的那台從快照消失，詳情要退回列表');
  if (base().media !== 'not all') return fail('那台消失後手機樣式要收掉：' + base().media);
  fire('asn:settings', SNAP);
  if (!(await waitFor(() => vis(row())))) return fail('快照回來後列表要在');
  if (node()) return fail('快照回來不該自動又開詳情');
  if (!(await open())) return fail('最後再選一台沒有進到詳情');
  await sleep(300);
  ${OK_CATCH_END_JS}`

export default {
  key: 'panelDevice',
  kind: '獨立設定視窗的設備詳情檢查',
  source: probe => panelDeviceProbeSource(probe),
  scenarios: [
    ...['aero', 'modern', 'line'].map(skin => ({ name: `panel-device-${skin}`, page: 'pages/panel/panel.html?kind=setting', width: 520, height: 760, state: { signedIn: true, panelDevice: true }, ready: '#app.win .panel-win', probe: { panelDevice: true, skin }, shot: `panel-device-${skin}.png` })),
    { name: 'panel-device-narrow', page: 'pages/panel/panel.html?kind=setting', width: 360, height: 700, state: { signedIn: true, panelDevice: true }, ready: '#app.win .panel-win', probe: { panelDevice: true } },
  ],
  table: scenario => (scenario.state?.panelDevice ? {
    site_releases: [{ version: '0.3.19', date: '2026-12-01', lines: ['示範'], platforms: ['官網'] }, { version: '0.3.17', date: '2026-11-20', lines: ['示範'], platforms: ['官網'] }],
    update_remote_request: {},
  } : undefined),
}
