// 冒煙探測「手機設備詳情的更新鈕」（probe.mdvupdate，#2983 乙）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 自行安裝版剛開 App（啟動不讀版本紀錄）：開詳情才讀版本紀錄與遠端狀態；落後的電腦按「更新」直接送出、
// 狀態照後台走（等接手、更新中、失敗的原因在「？」、要求消失回到「更新」）；別支手機照 Play 的版本比、只講去哪更新；這支手機走下載安裝、不開 Play。
import { OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS, deviceBtnJs } from '../smoke-probe-js.mjs'

export const mdvupdateProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  const waitFor = async fn => { for (let i = 0; i < 80; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const calls = cmd => (globalThis.__smokeCalls || []).filter(c => c[0] === cmd);
  const sec = () => [...document.querySelectorAll('.m-fourth .m-dv-node')].find(vis);
  const card = () => [...(sec()?.querySelectorAll('h4.m-dv-sech') ?? [])].find(h => h.textContent.trim() === 'ASN')?.nextElementSibling ?? null;
  const text = () => card()?.innerText.replace(/\\n+/g, '／') ?? '';
  const upd = () => card()?.querySelector('.asn-btn') ?? null;
  const fail = why => ({ ok: false, why: why + '（版本區「' + text() + '」）' });
  const reach = async (label, fn) => (await waitFor(fn)) ? null : fail('沒有等到「' + label + '」');
  const overflow = () => { const b = [...document.querySelectorAll('.m-sheet-body')].find(vis); return b && b.scrollWidth > b.clientWidth + 1 };
  ${deviceBtnJs()}
  if (calls('site_releases').length || calls('update_remote_status').length) return fail('剛開 App、詳情還沒開就讀了版本紀錄或遠端狀態（這個情境要的是啟動不讀版本紀錄的版本）');
  btn.click();
  const row = word => [...document.querySelectorAll('.m-dv-row')].find(r => vis(r) && r.textContent.includes(word));
  const openDetail = async word => {
    if (sec()) history.back();
    const r = await waitFor(() => (!sec() ? row(word) : null));
    if (!r) return fail('設備列表找不到「' + word + '」');
    [...r.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情').click();
    return reach(word + '的詳情', card);
  };
  const status = update => { globalThis.__smokeOverride = { update_remote_status: { nodes: [{ id: 'Q', update }, { id: 'M', update: null }] } } };

  let bad = await openDetail('辦公室'); if (bad) return bad;
  bad = await reach('有新版與「更新」鈕', () => text().includes('有新版 0.3.12') && upd()?.textContent.trim() === '更新'); if (bad) return bad;
  if (!calls('site_releases').length || !calls('update_remote_status').length) return fail('開詳情要讀版本紀錄與遠端狀態');
  const r = upd().getBoundingClientRect();
  if (Math.round(r.width) !== 100 || Math.round(r.height) !== 40) return fail('鈕要是 100×40，實際 ' + Math.round(r.width) + '×' + Math.round(r.height));

  status({ state: 'pending', detail: '' });
  upd().click();
  bad = await reach('已送出', () => text().includes('已送出，等它接手')); if (bad) return bad;
  const sent = calls('update_remote_request');
  if (sent.length !== 1 || sent[0][1]?.node !== 'Q') return fail('按一下就要送出那一台，實際 ' + JSON.stringify(sent));
  if (!upd().disabled || !upd().classList.contains('st-busy') || getComputedStyle(upd()).borderTopStyle === 'dashed') return fail('進行中的鈕要不能按、淡色（不是虛線框）');
  const spin = card().querySelector('.asn-spin')?.getBoundingClientRect();
  if (!spin || spin.width < 8 || spin.height < 8) return fail('「已送出」前面要看得到轉圈');

  status({ state: 'taken', detail: '' });
  bad = await openDetail('辦公室'); if (bad) return bad;
  bad = await reach('更新中', () => text().includes('更新中，完成後自動重開')); if (bad) return bad;

  status({ state: 'failed', detail: '下載更新檔失敗，請稍後再試' });
  bad = await openDetail('辦公室'); if (bad) return bad;
  bad = await reach('更新失敗', () => vis(card().querySelector('.m-err')) && text().includes('更新失敗')); if (bad) return bad;
  if (upd()?.textContent.trim() !== '重試' || upd().disabled) return fail('失敗要能按「重試」');
  if (text().includes('下載更新檔失敗')) return fail('原因要點「？」才出');
  card().querySelector('.asn-help').click();
  bad = await reach('失敗原因', () => vis(card().querySelector('.asn-note')) && text().includes('下載更新檔失敗，請稍後再試')); if (bad) return bad;
  if (overflow()) return fail('版本區撐出橫向捲動');

  status(null);
  bad = await openDetail('辦公室'); if (bad) return bad;
  bad = await reach('要求消失回到「更新」', () => upd()?.textContent.trim() === '更新' && !upd().disabled); if (bad) return bad;

  bad = await openDetail('另一支手機'); if (bad) return bad;
  bad = await reach('別支手機照 Play 的版本', () => text().includes('有新版 0.3.11')); if (bad) return bad;
  if (upd()) return fail('別支手機不該有更新鈕');
  card().querySelector('.asn-help').click();
  bad = await reach('去哪更新', () => text().includes('請在那支手機上更新')); if (bad) return bad;
  if (overflow()) return fail('打開「？」撐出橫向捲動');

  bad = await openDetail('這支手機'); if (bad) return bad;
  bad = await reach('這支手機的「更新」', () => text().includes('有新版 0.3.12') && upd()?.textContent.trim() === '更新'); if (bad) return bad;
  upd().click();
  bad = await reach('下載安裝', () => calls('android_update_download').length === 1); if (bad) return bad;
  if (calls('open_link').length || calls('update_remote_request').length !== 1) return fail('這支手機走下載安裝，不開 Play、也不送遠端要求');
  ${OK_CATCH_END_JS}`

const asnRow = (node, version) => [{ window_name: `${node}-ASN`, version, status: 'online', psm: '' }]
const agent = name => ({ name, status: 'idle', cwd_label: 'demo' })
const members = [
  { id: 'P', name: '手上這支', asn: asnRow('P', '0.3.8'), agents: [] },
  { id: 'Q', name: '辦公室', asn: asnRow('Q', '0.3.8'), agents: [agent('設計稿')] },
  { id: 'M', name: '另一支手機', asn: asnRow('M', '0.3.8'), agents: [agent('m1')] },
]
const table = () => ({
  __sideload: true,
  relay_list: { members },
  android_launchers: { machines: [{ node: 'P', platform: 'android', launcher: null }, { node: 'Q', platform: 'windows', launcher: null }, { node: 'M', platform: 'android', launcher: null }] },
  site_releases: [{ version: '0.3.12', date: '2026-12-07', lines: ['示範'], platforms: ['官網'] }, { version: '0.3.11', date: '2026-12-05', lines: ['示範'], platforms: ['官網', 'Play'] }],
  update_remote_status: { nodes: [{ id: 'Q', update: null }, { id: 'M', update: null }] },
  update_remote_request: {},
  android_update_check: { enabled: true, available: true, version: '0.3.12', line: '' },
  android_update_download: { path: 'ASN_0.3.12_android.apk', version: '0.3.12' },
  open_link: null,
})

const phone = (name, extra = {}) => ({ name, page: 'pages/m/m.html', state: { signedIn: true, mnoself: 'android', dvupdate: true }, ready: '#app.m .m-row-btn', probe: { mdvupdate: true }, shot: `${name}.png`, ...extra })

export default {
  key: 'mdvupdate',
  kind: '手機設備詳情的更新鈕檢查',
  source: probe => mdvupdateProbeSource(probe),
  scenarios: [phone('m-dvupdate'), phone('m-dvupdate-360', { width: 360 })],
  table: scenario => (scenario.state?.dvupdate ? table() : undefined),
}
