import { PID } from '../smoke-codes.mjs'
import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'

const BASE = Date.parse('2026-11-13T01:00:00Z')
const LINES = ['看過了，是截圖名稱的問題。', '改成新的名字就會過，我推上去了。\n等檢查跑完再看一次。', '好', '整套跑完：全部通過。\n另外順手量了手機寬度，沒有超出畫面。\n圖放在附件。']
const HISTORY = () => Array.from({ length: 210 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000e${String(i).padStart(4, '0')}`,
  dir: i % 3 === 0 ? 'me' : 'them', body: `第 ${i + 1} 則　${LINES[i % LINES.length]}`,
  created_at: new Date(BASE + i * 60_000).toISOString(),
  ...(i % 3 === 0 ? { delivered_at: new Date(BASE + i * 60_000 + 1000).toISOString() } : {}),
}))

export const followLatestProbeSource = ({ node }) => `(async () => {
  try {
  ${SLEEP_JS}
  const NODE = ${JSON.stringify(node)}, PARTNER = ${JSON.stringify(PID(node, 'demo'))};
  const shown = sel => [...document.querySelectorAll(sel)].find(e => e.getClientRects().length);
  const wait = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return fn() };
  const box = await wait(() => { const b = shown('.chatpane .msgs'); return b && b.querySelectorAll('.msg').length >= 150 ? b : null });
  if (!box) return { ok: false, why: '對話沒有載入足夠的訊息' };
  const gap = () => box.scrollHeight - box.scrollTop - box.clientHeight;
  if (!await wait(() => gap() <= 2)) return { ok: false, why: '打開對話沒有停在最底下，差 ' + gap() };
  const button = () => shown('.chatpane .to-latest-btn');
  const firstRow = () => { const top = box.getBoundingClientRect().top; return [...box.querySelectorAll('.msg')].find(e => e.getBoundingClientRect().bottom > top + 1) };
  const textOf = e => (e.textContent.match(/第 \\d+ 則/) || [''])[0];
  const offsetOf = text => { const e = [...box.querySelectorAll('.msg')].find(x => textOf(x) === text); return e ? e.getBoundingClientRect().top - box.getBoundingClientRect().top : null };
  let serial = 0;
  const arrive = async () => {
    const body = '新來的一則 ' + (++serial) + '：改好推上去了';
    globalThis.__smokeOverride = { relay_inbox: { messages: [{ id: '00000000-0000-4000-8000-0000000f000' + serial, from_node: NODE, from_agent: 'demo', from_partner_id: PARTNER, to_agent: '測試機', trust: 'member', body, created_at: new Date(${BASE} + (300 + serial) * 60000).toISOString() }] } };
    for (const fn of ((globalThis.__smokeListeners || {})['relay-bell'] || [])) fn({ event: 'relay-bell', payload: { kind: 'mail' } });
    if (!await wait(() => box.textContent.includes(body))) return false;
    await sleep(300);
    return true;
  };
  const stays = async label => {
    box.scrollTop = box.scrollHeight - box.clientHeight - 420;
    await sleep(300);
    if (button()) return label + '：還沒有新訊息就出現小鈕';
    const row = firstRow(), text = row && textOf(row), before = offsetOf(text);
    if (!text || before === null) return label + '：找不到正在看的那一則';
    if (!await arrive()) return label + '：新訊息沒有進到對話裡';
    const after = offsetOf(text);
    if (after === null || Math.abs(after - before) > 2) return label + '：畫面跳掉了，「' + text + '」從 ' + Math.round(before) + ' 變成 ' + (after === null ? '不見' : Math.round(after));
    return button() ? '' : label + '：往上翻著來新訊息，沒有出現小鈕';
  };
  let why = await stays('第一次');
  if (why) return { ok: false, why };
  button().click();
  if (!await wait(() => gap() <= 2 && !button())) return { ok: false, why: '按小鈕沒有捲到最底下或鈕沒消失，差 ' + gap() };
  why = await stays('第二次');
  if (why) return { ok: false, why };
  const b = button(), r = b.getBoundingClientRect(), area = box.getBoundingClientRect(), foot = shown('.chatpane .compose-row').getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return { ok: false, why: '小鈕太小：' + Math.round(r.width) + '×' + Math.round(r.height) };
  if (r.bottom > area.bottom + 1 || r.right > area.right + 1 || r.top < area.top) return { ok: false, why: '小鈕超出訊息區' };
  if (r.bottom > foot.top) return { ok: false, why: '小鈕蓋到輸入區' };
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!hit || !b.contains(hit)) return { ok: false, why: '小鈕中心被別的東西蓋住' };
  if (b.getAttribute('aria-label') !== '捲到最新訊息') return { ok: false, why: '小鈕的名字不對' };
  return { ok: true, why: Math.round(r.width) + '×' + Math.round(r.height) };
  ${CATCH_END_JS}`

const scenarios = SKIN_PAIRS.flatMap(([skin, label]) => [
  { name: `list-follow-latest-${label}`, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'claude', followLatest: true, ...(skin ? { skin } : {}) }, ready: '#app.win .actionbar', probe: { followLatest: { node: 'P' } }, shot: `list-follow-latest-${label}.png` },
  { name: `m-follow-latest-${label}`, page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', followLatest: true, ...(skin ? { skin } : {}) }, ready: '#app.m .m-chat .chatpane', probe: { followLatest: { node: 'Q' } }, shot: `m-follow-latest-${label}.png` },
])

export default {
  key: 'followLatest',
  kind: '往上翻舊訊息時畫面不跳的檢查',
  source: p => followLatestProbeSource(p.followLatest),
  scenarios,
  table: scenario => (scenario.state.followLatest ? { relay_chat_history: { messages: HISTORY() }, relay_ack: null, relay_read_sync: { marks: [] }, show_toast: null } : undefined),
}
