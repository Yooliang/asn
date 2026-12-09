// 冒煙探測「手機設備詳情的夥伴名單與返回」（probe.mdvbuddy，#2983）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 用真的瀏覽記錄走一遍：詳情的夥伴數和名單一致、先列 4 位、可展開收合、版本列寫得出版本；
// 點夥伴進對話後，左上返回與系統返回都回到這台；之後改從名單開對話，返回照舊回名單，不會被拉回那台。
import { OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS, deviceBtnJs } from '../smoke-probe-js.mjs'

export const mdvbuddyProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  const waitFor = async fn => { for (let i = 0; i < 80; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const tabs = () => [...document.querySelectorAll('.m-tabs [role=tab]')];
  const curTab = () => tabs().find(b => b.getAttribute('aria-selected') === 'true')?.textContent.trim() ?? '';
  const onScreen = e => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= -1 && r.right <= window.innerWidth + 1 };
  const sec = () => document.querySelector('.m-fourth .m-dv-node');
  const onDevice = () => sec()?.getAttribute('aria-label') === '辦公室' && onScreen(sec());
  const head = () => document.querySelector('.m-chathead');   // 名牌在不同外觀長在不同元素上，看整條頁首
  const chatWith = name => () => curTab() === '對話' && onScreen(head()) && head().textContent.includes(name);
  const steps = [];
  const fail = why => ({ ok: false, why: why + '（分頁「' + curTab() + '」；對話頁首「' + (head()?.textContent.trim() ?? '') + '」；走過：' + steps.join('、') + '）' });
  const reach = async (label, fn) => { await waitFor(fn); await sleep(400); if (!fn()) return fail('沒有走到「' + label + '」'); steps.push(label); return null };
  const listGroup = () => [...document.querySelectorAll('.m-group')].find(g => !g.closest('.m-fourth') && g.querySelector('.m-ghead')?.textContent.includes('辦公室'));
  const nickOf = row => row.querySelector('.b-nick').textContent.trim();
  const group = await waitFor(() => (listGroup()?.querySelector('.m-buddy') ? listGroup() : null));
  if (!group) return fail('名單上找不到辦公室那一組');
  const names = [...group.querySelectorAll('.m-buddy')].map(nickOf);
  if (names.length <= 4) return fail('假資料要超過 4 位才驗得到展開，名單只有 ' + names.length);
  ${deviceBtnJs()}
  btn.click();
  const detailBtn = () => { const row = [...document.querySelectorAll('.m-dv-row')].find(r => vis(r) && r.textContent.includes('辦公室')); return row ? [...row.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情') : null };
  const openDetail = async label => { const b = await waitFor(detailBtn); if (!b) return fail('設備列表找不到辦公室的「詳情」'); b.click(); return reach(label, onDevice) };
  let bad = await openDetail('詳情'); if (bad) return bad;
  const rows = () => [...sec().querySelectorAll('.m-group .m-buddy')];
  const shown = () => rows().map(nickOf).join('、');
  const heads = [...sec().querySelectorAll('h4.m-dv-sech')].map(h => h.textContent.trim());
  if (!heads.includes('夥伴 ' + names.length)) return fail('詳情的夥伴數和名單不一致：' + heads.join('／') + '，名單 ' + names.length + ' 位');
  if (!heads.includes('ASN') || !sec().textContent.includes('0.3.8')) return fail('版本列沒寫出這台的版本');
  if (shown() !== names.slice(0, 4).join('、')) return fail('先列的要是名單前 4 位：' + shown() + '／' + names.join('、'));
  const more = () => sec().querySelector('.m-group .m-dv-btns button');
  more().click(); await sleep(200);
  if (shown() !== names.join('、')) return fail('展開後要照名單列全部：' + shown());
  more().click(); await sleep(200);
  if (rows().length !== 4) return fail('收合後要回到 4 位');
  const target = names[1];   // 詳情和名單同一個順序（上面比過），兩邊都點第 2 列就是同一位
  const pick = () => rows()[1].click();
  const back = () => document.querySelector('.m-icon-btn.m-back').click();
  pick(); bad = await reach('點「' + target + '」進對話', chatWith(target)); if (bad) return bad;
  back(); bad = await reach('左上返回回到這台', onDevice); if (bad) return bad;
  pick(); bad = await reach('再點一次', chatWith(target)); if (bad) return bad;
  history.back(); bad = await reach('系統返回回到這台', onDevice); if (bad) return bad;
  history.back(); bad = await reach('再返回到設備列表', () => onScreen(document.querySelector('.m-fourth .m-dv-list'))); if (bad) return bad;
  bad = await openDetail('再進詳情'); if (bad) return bad;
  pick(); bad = await reach('第三次進對話', chatWith(target)); if (bad) return bad;
  tabs().find(b => b.textContent.trim().startsWith('夥伴')).click();
  bad = await reach('點底部的夥伴分頁', () => curTab().startsWith('夥伴')); if (bad) return bad;
  listGroup().querySelectorAll('.m-buddy')[1].click();
  bad = await reach('改從名單開同一位', chatWith(target)); if (bad) return bad;
  const depth = () => navigation.currentEntry.index;   // 對話分頁是記錄的底（0）
  if (depth() !== 0) return fail('改從名單開對話後還留著跳轉多推的那一筆，返回鍵會多按一次（深度 ' + depth() + '）');
  back(); bad = await reach('左上返回回名單', () => curTab().startsWith('夥伴')); if (bad) return bad;
  // 另一個入口：名單上那一組旁的鈕直接進詳情（進來的分頁是夥伴，不是設定）。回到這台之後，詳情自己的返回照舊：先回設備列表，再回夥伴
  const opt = listGroup().querySelector('.m-ghead-act');
  if (!opt) return fail('名單的辦公室那一組旁沒有進詳情的鈕');
  opt.click(); bad = await reach('從名單旁的鈕進詳情', onDevice); if (bad) return bad;
  pick(); bad = await reach('第四次進對話', chatWith(target)); if (bad) return bad;
  history.back(); bad = await reach('系統返回回到這台（名單入口）', onDevice); if (bad) return bad;
  history.back(); bad = await reach('回設備列表（名單入口）', () => onScreen(document.querySelector('.m-fourth .m-dv-list'))); if (bad) return bad;
  history.back(); bad = await reach('回夥伴分頁', () => curTab().startsWith('夥伴')); if (bad) return bad;
  // 跳轉後點第四格回詳情、再點另一位：舊的退掉再鋪新的，不累積（#3009、#3132）
  listGroup().querySelector('.m-ghead-act').click(); bad = await reach('第三次進詳情', onDevice); if (bad) return bad;
  pick(); bad = await reach('第五次進對話', chatWith(target)); if (bad) return bad;
  tabs()[3].click(); bad = await reach('點第四格回詳情', onDevice); if (bad) return bad;
  rows()[0].click(); bad = await reach('改點另一位', chatWith(names[0])); if (bad) return bad;
  if (depth() !== 4) return fail('回內頁再點另一位後，底層上面只該有回程那 4 筆：夥伴分頁、設備列表、詳情、對話（深度 ' + depth() + '）');
  history.back(); bad = await reach('系統返回回到這台（第二位）', onDevice); if (bad) return bad;
  ${OK_CATCH_END_JS}`

const DAY = 86_400_000
const agent = (name, status = 'idle') => ({ name, status, cwd_label: 'demo' })
const members = [{
  id: 'Q', name: '辦公室', asn: [{ window_name: 'Q-ASN', version: '0.3.8', status: 'online', psm: '' }],
  agents: [agent('設計稿', 'busy'), agent('審稿'), agent('報表整理'), agent('資料清洗', 'away'), agent('值班'), agent('名字很長的那一位夥伴用來看會不會擠出去')],
}]
const table = () => ({
  relay_list: { members },
  android_launchers: { machines: [{ node: 'P', platform: 'android', launcher: null }, { node: 'Q', platform: 'windows', launcher: null }] },
  android_known_list: { peers: [{ node: 'Q', name: '辦公室', confirmed: true, fp: '0123456789abcdef0123456789abcdef', first_seen_ms: Date.now() - 60 * DAY }] },
})

const phone = (name, extra = {}) => ({ name, page: 'pages/m/m.html', state: { signedIn: true, mnoself: 'android', dvbuddy: true }, ready: '#app.m .m-row-btn', probe: { mdvbuddy: true }, shot: `${name}.png`, ...extra })

export default {
  key: 'mdvbuddy',
  kind: '手機設備詳情的夥伴名單與返回檢查',
  source: probe => mdvbuddyProbeSource(probe),
  scenarios: [phone('m-dvbuddy'), phone('m-dvbuddy-360', { width: 360 })],
  table: scenario => (scenario.state?.dvbuddy ? table() : undefined),
}
