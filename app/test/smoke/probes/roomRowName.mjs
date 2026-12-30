import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { storeWithMe } from '../smoke-me.mjs'

const room = (id, name, over = {}) => ({ id, name, members: [{ member: 'Q~demo', name: 'demo' }], mine: [{ member: 'Q~demo', unread: 0 }], last_seq: 1, last_at: '2026-12-28T01:00:00Z', last_body: '明天十點開會。', last_from_name: '小工', last_from_kind: 'ai', created_at: '2026-10-29T00:00:00Z', ...over })
const ROOMS = [room('g1', '小組 gy'), room('g2', '名字很長很長的專案討論群組，一行一定放不下的那一種'), room('g3', '新群組', { last_seq: 0, last_body: null, last_at: null })]
const MEMBERS = [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }]

const source = tab => `(async () => { try {
  ${SLEEP_JS}
  const shown = e => e.getClientRects().length > 0;
  const until = async f => { for (let i = 0; i < 80; i++) { const v = f(); if (v) return v; await sleep(100) } return null };
  const tabBtn = await until(() => [...document.querySelectorAll('.m-tabs button, .top-tabs button')].filter(shown).find(b => b.textContent.trim() === ${JSON.stringify(tab)}));
  if (!tabBtn) return { ok: false, why: '找不到「${tab}」分頁' };
  tabBtn.click();
  const rows = await until(() => { const r = [...document.querySelectorAll('.list-pane button')].filter(e => shown(e) && e.querySelector(':scope > .room-av-wrap')); return r.length === ${ROOMS.length} ? r : null });
  if (!rows) return { ok: false, why: '「${tab}」沒有列出 ${ROOMS.length} 個群組' };
  await sleep(300);
  const seen = [];
  for (const r of rows) {
    const nick = r.querySelector('.b-nick'), line = r.querySelector('.b-line'), last = r.querySelector('.b-psm'), text = nick.textContent.trim();
    const n = nick.getBoundingClientRect(), l = line.getBoundingClientRect(), p = last && last.getBoundingClientRect(), box = r.getBoundingClientRect();
    const size = parseFloat(getComputedStyle(nick).fontSize);
    seen.push(text.slice(0, 4) + ' 字 ' + size + ' 名字高 ' + n.height.toFixed(1) + ' 行高 ' + l.height.toFixed(1));
    if (n.bottom > l.bottom + 0.6 || n.top < l.top - 0.6) return { ok: false, why: '「' + text + '」被切掉：名字 ' + n.height.toFixed(1) + '，那一行只留 ' + l.height.toFixed(1) };
    if (n.height < size * 1.2) return { ok: false, why: '「' + text + '」的行高裝不下字：字 ' + size + '，行 ' + n.height.toFixed(1) };
    const count = r.querySelector('.b-st').getBoundingClientRect(), hidden = count.top >= l.bottom - 0.6;
    if (!hidden && count.bottom > l.bottom + 0.6) return { ok: false, why: '「' + text + '」的人數只露出一半' };
    if (hidden !== (text.length > 20)) return { ok: false, why: '「' + text + '」' + (hidden ? '短，人數卻不見了' : '放不下時，人數沒有先收起來') };
    if (p && p.top < n.bottom - 0.6) return { ok: false, why: '「' + text + '」下半被最後一句蓋住' };
    if (n.bottom > box.bottom || (p && p.bottom > box.bottom)) return { ok: false, why: '「' + text + '」那一列裝不下兩行' };
  }
  return { ok: true, why: innerWidth + '：' + seen.join('；') };
  ${CATCH_END_JS}`

const scene = (width, tab, phone) => ({ name: `list-room-row-name-${width}`, page: 'pages/list/list.html', width, height: 780, state: { signedIn: true, skin: 'line' }, ready: '#app.win .list-pane', probe: { roomRowName: tab, phone }, shot: `list-room-row-name-${width}.png` })

export default {
  key: 'roomRowName',
  kind: '群組列的名字看得到全部',
  source: probe => source(probe.roomRowName),
  scenarios: [scene(360, '夥伴', true), scene(420, '對話', false), scene(1100, '對話', false)],
  table: (s, t) => (s.probe?.roomRowName
    ? { ...(s.probe.phone ? { __phoneShell: true } : {}), relay_list: { members: MEMBERS }, store_load: storeWithMe(t, { winMode: 'merged' }), relay_rooms: { rooms: ROOMS }, relay_group: { by: 'action', values: { group_confirm_list: { confirms: [] } }, fallback: null } }
    : undefined),
}
