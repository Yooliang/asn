import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { SLEEP_JS } from '../smoke-probe-js.mjs'

const WIDTH = 390
const phone = { page: 'pages/m/m.html', width: WIDTH }
const desk = { page: 'pages/list/list.html', width: WIDTH, height: 780 }

const SCREENS = [
  { ...phone, key: 'm-390-roster', state: { mbar: 'claude', mtab: 'list' }, ready: '#app.m section[aria-label="夥伴"] .m-buddy' },
  { ...phone, key: 'm-390-chat', state: { mbar: 'offline', chatMsgs: true }, ready: '#app.m .m-chat .chatpane' },
  { ...phone, key: 'm-390-notice', state: { mnotice: 'tab' }, ready: '#app.m .m-notice .msg' },
  { ...phone, key: 'm-390-settings', state: { mtab: 'me' }, ready: '#app.m .m-pager .m-search' },
  { ...desk, key: 'list-390-roster', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'roster' } },
  { ...desk, key: 'list-390-chat', state: { partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: { width390: 'chat' } },
  { ...desk, key: 'list-390-settings', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'settings' } },
  { ...desk, key: 'list-390-inner', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'inner' } },
  { ...desk, key: 'list-390-notice', state: { dnotice: 'merged' }, ready: '#app.win .m-tabs button[data-tab="notice"]', probe: { width390: 'notice' } },
  { ...desk, key: 'list-390-plus', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'plus' } },
]

const scenarios = SCREENS.flatMap(({ key, state, ...screen }) => SKIN_PAIRS.map(([skin, label]) => ({
  ...screen,
  name: `${key}-${label}`,
  state: { signedIn: true, ...state, ...(skin ? { skin } : {}) },
  shot: `${key}-${label}.png`,
})))

const source = probe => `(async () => {
  ${SLEEP_JS}
  const kind = ${JSON.stringify(probe?.width390 ?? '')};
  const q = s => document.querySelector(s);
  const shown = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const until = async (f, n = 50) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(100) } return !!f() };
  const skin = document.documentElement.getAttribute('data-skin') || '';
  const tabs = () => [...document.querySelectorAll('.list-pane .m-tabs button[data-tab]')];
  const tabOf = k => tabs().find(b => b.getAttribute('data-tab') === k);
  const labels = () => tabs().map(b => b.querySelector('span')?.textContent.trim());
  const px = () => { const a = q('#app'); const v = a && a.__vue_app__; const c = v && v._container && v._container._vnode && v._container._vnode.component; return c && c.proxy };
  if (kind === 'settings' || kind === 'inner') {
    tabOf('me')?.click();
    if (!await until(() => shown(q('.nf-home')))) return { ok: false, why: '窄版點「設定」後沒有看到設定首頁' };
  }
  if (kind === 'inner') {
    const api = px();
    if (!api?.narrowFourth?.open({ kind: 'setting', cat: 'me' })) return { ok: false, why: '窄版內頁開不起來' };
    if (!await until(() => shown(q('.nf-host .m-head')))) return { ok: false, why: '窄版內頁沒有手機頁頭' };
  }
  if (kind === 'notice') {
    tabOf('notice')?.click();
    const bubbles = () => document.querySelectorAll('.shell > .list-pane .content .m-chat .msg .m-body').length;
    if (!await until(() => bubbles() >= 4, 40)) return { ok: false, why: '窄視窗按「通知」後沒有看到通知頁的氣泡，實際 ' + bubbles() + ' 則' };
  }
  if (kind === 'plus') {
    q('.list-pane .m-head .m-plus-wrap > button')?.click();
    if (!await until(() => shown(q('.m-plus-menu')))) return { ok: false, why: '窄版夥伴頁右上角「＋」選單沒有打開' };
    const items = [...document.querySelectorAll('.m-plus-menu button')].map(b => b.textContent.trim());
    if (items.join('|') !== '建立群組|加入群組／貼邀請碼|開新夥伴') return { ok: false, why: '「＋」選單三項不對：' + items.join('|') };
  }
  if (tabs().length !== 4) return { ok: false, why: '窄版手機分頁列應有 4 格，實際 ' + tabs().length };
  const want = kind === 'inner' ? null : '夥伴|對話|設定|通知';
  if (want && labels().join('|') !== want) return { ok: false, why: '窄版分頁字或順序不對：' + labels().join('|') };
  if (kind === 'inner' && (labels()[3] === '通知' || !labels()[3])) return { ok: false, why: '內頁開著時第四格應換成內頁標題，實際「' + labels()[3] + '」' };
  if (shown(q('.list-pane > .me')) || shown(q('.list-pane > .top-tabs'))) return { ok: false, why: '窄版還看得到電腦的「我」區塊或上方分頁列' };
  if (shown(q('.list-pane .rail'))) return { ok: false, why: '窄版左邊還留著設備小頁籤，手機預設沒有' };
  const ghead = [...document.querySelectorAll('.list-pane .list .g-head')].find(shown);
  if (ghead) { const gs = getComputedStyle(ghead); if (gs.fontSize !== '16px' || Number(gs.fontWeight) < 700) return { ok: false, why: '窄版分組標題字體沒對齊手機粗體大字：' + gs.fontSize + '／' + gs.fontWeight }; }
  const shellEl = q('.shell.narrow-frame');
  if (!shellEl) return { ok: false, why: '窄版沒有手機框' };
  if (shellEl.querySelector('.titlebar, .t-btns, .tb')) return { ok: false, why: '手機框裡面還放著視窗鈕，視窗鈕要由外層包' };
  const titlebar = q('.win > .titlebar');
  if (!shown(titlebar)) return { ok: false, why: '外層標題列不見了，視窗鈕要由外層包' };
  const bar = q('.win > .titlebar .t-btns');
  if (!shown(bar) || bar.getBoundingClientRect().right < window.innerWidth - 20) return { ok: false, why: '外層視窗鈕不在標題列右邊' };
  const tr = titlebar.getBoundingClientRect(), sr = shellEl.getBoundingClientRect();
  if (tr.bottom > sr.top + 2) return { ok: false, why: '標題列疊進手機框：標題列底 ' + Math.round(tr.bottom) + '，框頂 ' + Math.round(sr.top) };
  const tabsEl = q('.list-pane .m-tabs');
  if (kind === 'chat' && skin === 'line') {
    if (shown(tabsEl)) return { ok: false, why: 'LINE 窄版對話頁應藏起分頁列，照手機' };
  } else if (!shown(tabsEl)) return { ok: false, why: '窄版看不到手機分頁列' };
  else if (skin === 'line' && kind !== 'chat') {
    if (tabsEl.getBoundingClientRect().bottom < window.innerHeight - 4) return { ok: false, why: 'LINE 窄版分頁列不在底部，實際 bottom ' + Math.round(tabsEl.getBoundingClientRect().bottom) + '／視窗高 ' + window.innerHeight };
    if (tabsEl.getBoundingClientRect().height < 50) return { ok: false, why: 'LINE 窄版分頁列不是底部有字的高度' };
  } else if (tabsEl.getBoundingClientRect().top > tr.bottom + 2) return { ok: false, why: '窄版分頁列不在手機框最上面，實際 top ' + Math.round(tabsEl.getBoundingClientRect().top) + '，外層標題列底 ' + Math.round(tr.bottom) };
  const head = kind === 'chat' ? q('.chat-area .m-head') : kind === 'inner' ? q('.nf-host .m-head') : kind === 'notice' ? q('.content .m-head') : q('.list-pane > .m-head');
  if (!shown(head)) return { ok: false, why: '窄版這一頁沒有手機頁頭' };
  const hr = head.getBoundingClientRect(), br = bar.getBoundingClientRect();
  if (br.bottom > hr.top + 2) return { ok: false, why: '視窗鈕疊進頁頭：鈕底 ' + Math.round(br.bottom) + '，頁頭頂 ' + Math.round(hr.top) };
  if (kind === 'roster' || kind === 'plus') {
    const plus = q('.list-pane > .m-head .m-plus-wrap > button');
    if (!shown(plus) || plus.getBoundingClientRect().right > hr.right + 2 || plus.getBoundingClientRect().right < hr.right - 60) return { ok: false, why: '「＋」不在夥伴頁頁頭右側' };
  }
  if (kind === 'settings' && head.querySelector('.m-title')?.textContent.trim() !== '設定') return { ok: false, why: '設定首頁頁頭標題不對' };
  if (kind === 'inner' && !shown(head.querySelector('button[aria-label="返回"]'))) return { ok: false, why: '內頁頁頭沒有返回鈕' };
  return { ok: true, why: '' };
})()`

const table = (scenario, base) => {
  if (!['roster', 'settings', 'inner', 'plus'].includes(scenario.probe?.width390)) return undefined
  return { store_load: { ...base.store_load, values: { ...base.store_load.values, me: JSON.stringify({ winMode: 'merged' }) } } }
}

export default {
  key: 'width390',
  kind: '390 寬窄版手機框',
  source,
  scenarios,
  table,
}
