import { fid } from '../smoke-codes.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'
import { CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS, pollJs } from '../smoke-probe-js.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { SEED_DEFAULT } from '../../../ui/lib/rooms/groups.mjs'

const CARDS = { ask: 10, exec: 3 }
const MEMBERS = [{ id: 'P', name: '測試機', agents: [{ name: 'demo', status: 'idle', cwd_label: 'f' }] }]
const AT = Date.UTC(2026, 11, 31, 1)
const LOG = [
  { k: 'me', text: '這個月的報表整理好了嗎？', t: AT + 1 * 60_000 }, { k: 'them', who: 'demo', text: '整理好了，總共三份。', t: AT + 2 * 60_000 },
  { k: 'me', text: '先給我看營收那一份。', t: AT + 3 * 60_000 }, { k: 'them', who: 'demo', text: '好，營收比上個月多一成。', t: AT + 4 * 60_000 },
  { k: 'me', text: '支出呢？', t: AT + 5 * 60_000 }, { k: 'them', who: 'demo', text: '支出跟上個月差不多，細項在第二頁。', t: AT + 6 * 60_000 },
]

export const inviteShortProbeSource = kind => `(async () => { try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${pollJs('waitFor', 80)}
  const kind = ${JSON.stringify(kind)}, bad = [];
  const all = (sel, root = document) => [...root.querySelectorAll(sel)].filter(vis);
  const find = (sel, text, root = document) => all(sel, root).find(e => e.textContent.trim().includes(text));
  const top = await waitFor(() => find('.m-chathead .m-head-more', '') || find('.m-chathead .m-plate', '') || all('.actionbar .abtn[data-slot="group"]')[0] || find('.actionbar .abtn', '管理') || all('.mbtn[data-slot="more"]')[0]);
  if (!top) return { ok: false, why: '對話上方沒有選單' };
  top.click();
  const item = await waitFor(() => find('.m-ops-item, .ab-menu button, [role="menuitem"]', '邀請成員'));
  if (!item) return { ok: false, why: '選單裡沒有「邀請成員」' };
  item.click();
  const panel = await waitFor(() => all('.gs-panel')[0]);
  if (!panel) return { ok: false, why: '打不開「邀請成員」' };
  const line = await waitFor(() => find('.gs-line-now', '${CARDS.ask}', panel));
  if (!line || !line.textContent.includes('${CARDS.exec}')) return { ok: false, why: '額度那一行沒有寫出目前的張數' };
  const box = e => e.getBoundingClientRect();
  const lines = all('.gs-line', panel).filter(l => all('.asn-btn', l)[0]), sw = all('.gs-consent', panel)[0], track = sw && all('.asn-toggle-track', sw)[0], ok = find('.gs-foot button', '產生邀請連結', panel);
  if (lines.length !== 2 || !track || !ok) return { ok: false, why: '少了額度、最近幾則、同意或產生連結' };
  if (!lines[1].textContent.includes('${SEED_DEFAULT}')) bad.push('最近那一行沒有寫出則數');
  if (all('.gs-askcards, .gs-execcards, .gs-seedlist', panel).length) bad.push('一打開就展開了張數或最近的對話');
  const right = e => box(e).right;
  const edge = [track, ...lines.map(l => all('.asn-btn', l)[0])].map(right);
  if (Math.max(...edge) - Math.min(...edge) > 1) bad.push('右邊沒有對齊：' + edge.map(Math.round).join('、'));
  const spots = () => [panel, sw, ok].map(e => { const r = box(e); return [r.top, r.height, r.left].map(Math.round).join('/') }).join(' ');
  const off = spots();
  if (!ok.disabled) bad.push('沒開同意就能按');
  sw.click(); await sleep(300);
  if (ok.disabled) bad.push('開了同意還是不能按');
  if (spots() !== off) bad.push('切換同意時畫面會跳：' + off + ' → ' + spots());
  if (kind !== 'on') { sw.click(); await sleep(300) }
  const openLine = async (i, sel) => {
    all('.asn-btn', lines[i])[0].click();
    if (!await waitFor(() => all(sel, panel)[0], 20)) bad.push('按了沒有展開：' + sel);
    await sleep(200);
    const f = box(ok);
    if (f.bottom > innerHeight + 1 || f.top < 0) bad.push('展開後按鈕被推出畫面：下緣 ' + Math.round(f.bottom) + '／' + innerHeight);
  };
  await openLine(0, '.gs-askcards');
  if (kind !== 'cards') { all('.asn-btn', lines[0])[0].click(); await sleep(200) }
  if (kind !== 'cards') {
    await openLine(1, '.gs-num');
    if (kind !== 'seed') { all('.asn-btn', lines[1])[0].click(); await sleep(200) }
  }
  if (kind === 'off' && spots() !== off) bad.push('收起來之後沒有回到原樣');
  document.activeElement?.blur?.();
  return bad.length ? { ok: false, why: bad.join('；') } : { ok: true, why: innerWidth + '×' + innerHeight };
  ${CATCH_END_JS}`

const scene = (name, size, kind, skin = '') => ({
  name: `list-invite-${name}`, page: 'pages/list/list.html', ...size, state: { signedIn: true, inviteShort: true, ...(skin ? { skin } : {}) },
  ready: '#app.win .buddy', probe: { inviteShort: kind }, shot: `list-invite-${name}.png`,
})
const PHONE = { width: 390, height: 780 }

export default {
  key: 'inviteShort',
  kind: '邀請成員一打開只有幾行，切同意不跳、展開不推走按鈕',
  source: p => inviteShortProbeSource(p.inviteShort),
  scenarios: [
    ...SKIN_PAIRS.map(([skin, label]) => scene(`390-${label}`, PHONE, 'off', skin)),
    scene('390-on', PHONE, 'on'), scene('390-cards', PHONE, 'cards'), scene('390-seed', PHONE, 'seed'),
    scene('1100', { width: 1100, height: 720 }, 'off'), scene('320-seed', { width: 320, height: 568 }, 'seed'),
  ],
  table: (scenario, t) => {
    if (!scenario.state?.inviteShort) return undefined
    return {
      relay_list: { members: MEMBERS },
      relay_group: { by: 'action', values: { group_confirm_list: { confirms: [] }, group_card_empty_list: { rows: [], defaults: CARDS } }, fallback: null },
      store_load: storeWithMe(t, deskMe({ tabs: [fid('P', 'demo')] }), { chats: JSON.stringify({ friends: [], logs: { [fid('P', 'demo')]: LOG } }) }),
    }
  },
}
