import { OK_CATCH_END_JS, SLEEP_JS, VIS_RECT_JS, chatPaneJs } from '../smoke-probe-js.mjs'

const SHORT = '登入那一頁的字在小螢幕會被切到，我晚點修。'
const LONG = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 項：確認完成`).join('\n')

export const MSG_MENU_MSGS = [
  { seq: 1, from: 'P~測試機', at: '2026-12-09T01:00:00Z', body: LONG, relation: 'other', from_kind: 'ai' },
  { seq: 2, from: 'P~測試機', at: '2026-12-09T01:01:00Z', body: SHORT, relation: 'other', from_kind: 'ai' },
]

export const msgMenuProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_RECT_JS}
  ${chatPaneJs()}
  const until = async f => { for (let i = 0; i < 80; i++) { const v = f(); if (v) return v; await sleep(50) } return f() };
  const bubbleWith = text => [...pane.querySelectorAll('.msgs:not(.msg-lift-ctx) .msg .m-body')].find(b => b.textContent.includes(text)) || null;
  const q = s => pane.querySelector(s);
  const inside = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 };
  const box = el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(',') };
  const touch = (el, type) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', clientX: r.left + 10, clientY: Math.max(r.top + 10, 60) })) };
  const longPress = async el => { touch(el, 'pointerdown'); await sleep(700); touch(el, 'pointerup'); el.click(); await sleep(200) };
  const check = () => {
    const lift = q('.msg-lift'), menu = q('.msg-menu');
    if (!lift || !menu) return '長按沒有浮出泡泡與選單';
    if (!q('.msg-menu-layer.is-touch.asn-frost')) return '背景沒有模糊層';
    if (!inside(lift) || !inside(menu)) return '泡泡或選單超出畫面：泡泡 ' + box(lift) + '，選單 ' + box(menu) + '，視窗 ' + innerWidth + 'x' + innerHeight;
    if (lift.getBoundingClientRect().bottom > menu.getBoundingClientRect().top + 1) return '選單蓋到泡泡：泡泡 ' + box(lift) + '，選單 ' + box(menu);
    return '';
  };
  const short = await until(() => bubbleWith('小螢幕會被切到'));
  if (!short) return { ok: false, why: '找不到群組訊息' };
  const look = el => { const s = getComputedStyle(el); return [s.backgroundColor, s.backgroundImage, s.color, s.fontSize, s.borderRadius].join('|') };
  const want = look(short);
  await longPress(bubbleWith('第 40 項'));
  if (check()) return { ok: false, why: '長訊息：' + check() };
  q('.msg-menu-layer').click();
  await sleep(100);
  await longPress(short);
  if (check()) return { ok: false, why: check() };
  if (look(q('.msg-lift')) !== want) return { ok: false, why: '浮起來的泡泡樣子跟原本不一樣：原本 ' + want + '，浮起 ' + look(q('.msg-lift')) };
  if (q('.msg-menu-layer .m-av, .msg-menu-layer .who, .msg-menu-layer .l-name')) return { ok: false, why: '浮起來的不該帶頭像或名字' };
  const items = [...pane.querySelectorAll('.msg-menu .msg-menu-item')];
  if (items.map(i => i.dataset.key).join() !== 'reply,mention,copy,select,share') return { ok: false, why: '群組長按選單項目不對：' + items.map(i => i.dataset.key).join() };
  if (items.some(i => i.getBoundingClientRect().height < 44)) return { ok: false, why: '選單有可按高度不到 44 的項目' };
  items[1].click();
  await sleep(200);
  if (!q('.msg-menu-member') || !q('.msg-menu-search') || !inside(q('.msg-menu'))) return { ok: false, why: '標記別人的第二層沒有成員清單、搜尋框，或超出畫面' };
  const list = q('.msg-menu-list'), one = q('.msg-menu-member');
  for (let i = 0; i < 20; i++) list.appendChild(one.cloneNode(true));
  window.dispatchEvent(new Event('resize'));
  await sleep(200);
  if (!inside(q('.msg-menu')) || list.scrollHeight <= list.clientHeight) return { ok: false, why: '成員很多時名單沒有在框內捲動：框 ' + box(q('.msg-menu')) };
  q('.msg-menu-layer').click();
  await sleep(100);
  await longPress(short);
  q('.msg-menu-item[data-key="select"]').click();
  await sleep(200);
  if (!String(getSelection()).includes('小螢幕會被切到') || !q('.msg-menu-done') || !inside(q('.msg-menu-done'))) return { ok: false, why: '「選取文字」沒有選到整段，或沒有「完成」' };
  q('.msg-menu-done').click();
  await sleep(100);
  if (q('.msg-menu-layer')) return { ok: false, why: '按「完成」沒有關掉' };
  await longPress(short);
  if (check()) return { ok: false, why: check() };
  ${OK_CATCH_END_JS}`

const phone = skin => ({ name: `list-msg-menu-touch-${skin}`, page: 'pages/list/list.html', width: 390, height: 760, state: { signedIn: true, groupTab: true, msgMenu: true, ...(skin === 'aero' ? {} : { skin }) }, ready: '#app.win .chat-area .m-chathead', probe: { msgMenu: true }, shot: `list-msg-menu-touch-${skin}.png` })

export default {
  key: 'msgMenu',
  kind: '手機寬度長按訊息選單檢查',
  source: () => msgMenuProbeSource(),
  scenarios: ['aero', 'modern', 'line'].map(phone),
  table: scenario => (scenario.state?.msgMenu ? { relay_room_read: { messages: MSG_MENU_MSGS }, android_room_read: { messages: MSG_MENU_MSGS } } : undefined),
}
