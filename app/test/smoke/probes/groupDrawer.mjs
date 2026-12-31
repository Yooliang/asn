import { fid } from '../smoke-codes.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'
import { CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS, pollJs } from '../smoke-probe-js.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'

const MEMBERS = [{ id: 'P', name: '測試機', agents: [{ name: 'demo', status: 'idle', cwd_label: 'f' }] }]
const WANT = { create: ['建立群組', '建立群組'], join: ['加入群組／貼邀請碼', '加入群組'], invite: ['邀請成員', '邀請'] }

export const groupDrawerProbeSource = kind => `(async () => { try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${pollJs('waitFor', 80)}
  const kind = ${JSON.stringify(kind)}, bad = [], phone = innerWidth < 780;
  const [entry, title] = ${JSON.stringify(WANT[kind])};
  const all = (sel, root = document) => [...root.querySelectorAll(sel)].filter(vis);
  const find = (sel, text, root = document) => all(sel, root).find(e => e.textContent.trim().includes(text));
  const top = await waitFor(() => kind === 'invite'
    ? all('.m-chathead .m-head-more')[0] || all('.m-chathead .m-plate')[0] || find('.actionbar .abtn', '管理')
    : all('.nsw-pg[data-page="partners"] .m-head .m-plus-wrap > button')[0]);
  if (!top) return { ok: false, why: '找不到打開選單的按鈕' };
  top.click();
  const item = await waitFor(() => find('.m-plus-menu button, .m-ops-item, .ab-menu button, [role="menuitem"]', entry));
  if (!item) return { ok: false, why: '選單裡沒有「' + entry + '」' };
  item.click();
  const panel = await waitFor(() => all('.gs-panel')[0]);
  if (!panel) return { ok: false, why: '打不開「' + entry + '」' };
  await sleep(400);
  const box = e => e.getBoundingClientRect(), p = box(panel);
  const sheet = panel.closest('.m-ops.sheet'), grip = sheet && all('.m-ops-grip', sheet)[0];
  const h = find(phone ? '.m-ops-h' : '.dlg-head h3', title, panel), foot = all('.gs-foot button', panel), input = all('.gs-input', panel)[0];
  if (!h || !foot.length || !input) return { ok: false, why: '少了標題、按鈕或輸入框' };
  if (phone) {
    if (!grip || box(grip).bottom > p.top + 1) bad.push('上緣沒有可以往下拉的橫桿');
    if (Math.abs(p.bottom - innerHeight) > 1 || p.left > 1 || innerWidth - p.right > 1) bad.push('抽屜沒有貼齊畫面下緣和左右');
    if (all('.dlg-x', panel).length) bad.push('抽屜還留著電腦小窗的關閉鈕');
    if (!input.matches('.m-ops-input')) bad.push('輸入框不是共用抽屜的樣式');
  } else {
    if (sheet || !panel.matches('.dlg')) bad.push('電腦不該變成抽屜');
    if (p.bottom > innerHeight - 8 || p.top < 8) bad.push('電腦小窗沒有留邊');
    if (!input.matches('.set-input')) bad.push('輸入框不是共用的樣式');
  }
  for (const b of foot) { const r = box(b); if (r.bottom > innerHeight + 1 || r.top < p.top) bad.push('按鈕不在畫面裡：' + b.textContent.trim()) }
  const boxes = all('.gs-input', panel);
  for (const e of boxes) { const r = box(e); if (r.right > p.right + 1 || r.left < p.left - 1) bad.push('輸入框超出抽屜') }
  if (all('.gs-body', panel).some(e => e.scrollWidth > e.clientWidth + 1)) bad.push('內容可以左右捲');
  document.activeElement?.blur?.();
  return bad.length ? { ok: false, why: bad.join('；') } : { ok: true, why: innerWidth + '×' + innerHeight };
  ${CATCH_END_JS}`

const scene = (name, size, kind, skin = '') => ({
  name: `list-group-drawer-${name}`, page: 'pages/list/list.html', ...size, state: { signedIn: true, groupDrawer: kind, ...(skin ? { skin } : {}) },
  ready: '#app.win .buddy', probe: { groupDrawer: kind }, shot: `list-group-drawer-${name}.png`,
})
const PHONE = { width: 390, height: 780 }

export default {
  key: 'groupDrawer',
  kind: '建立群組、加入群組、邀請成員：手機是共用抽屜，電腦是小窗，輸入框用共用樣式',
  source: p => groupDrawerProbeSource(p.groupDrawer),
  scenarios: [
    ...SKIN_PAIRS.map(([skin, label]) => scene(`390-invite-${label}`, PHONE, 'invite', skin)),
    scene('390-create', PHONE, 'create'), scene('390-join', PHONE, 'join'),
    scene('1100-invite', { width: 1100, height: 720 }, 'invite'),
  ],
  table: (scenario, t) => {
    const kind = scenario.state?.groupDrawer
    if (!kind) return undefined
    const f = fid('P', 'demo')
    return {
      relay_list: { members: MEMBERS },
      relay_group: { by: 'action', values: { group_confirm_list: { confirms: [] }, group_card_empty_list: { rows: [] } }, fallback: null },
      store_load: storeWithMe(t, deskMe({ tabs: kind === 'invite' ? [f] : [] }), { chats: JSON.stringify({ friends: [], logs: { [f]: [{ k: 'me', text: '早安', t: Date.UTC(2026, 11, 31, 1) }] } }) }),
    }
  },
}
