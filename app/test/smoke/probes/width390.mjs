import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { SLEEP_JS } from '../smoke-probe-js.mjs'
import { EXPECTED_STRUCTURE, STRUCTURE_JS } from '../structure-compare.mjs'
import { fid } from '../smoke-codes.mjs'
import { acctshotsRoster } from './acctshots.mjs'

export const CHAT_MEMBERS = [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', online: false, cwd_label: 'demo' }] }]
export const CHAT_LAUNCHERS = { machines: [{ node: 'Q', online: true, launcher: { profiles: [] } }] }

const WIDTH = 390
const phone = { page: 'pages/m/m.html', width: WIDTH }
const desk = { page: 'pages/list/list.html', width: WIDTH, height: 780 }

const SCREENS = [
  { ...phone, key: 'm-390-roster', state: { mbar: 'claude', mtab: 'list' }, ready: '#app.m section[aria-label="夥伴"] .m-buddy', probe: { width390: 'phone-plus' } },
  { ...phone, key: 'm-390-chat', state: { mbar: 'offline', chatMsgs: true }, ready: '#app.m .m-chat .chatpane', probe: { width390: 'phone-chat' } },
  { ...phone, key: 'm-390-notice', state: { mnotice: 'tab' }, ready: '#app.m .m-notice .msg', probe: { width390: 'phone-notice' } },
  { ...phone, key: 'm-390-account', state: { mtab: 'me', mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: { width390: 'phone-account' } },
  { ...phone, key: 'm-390-device', state: { mtab: 'me', mnoself: 'android' }, ready: '#app.m .m-row-btn', probe: { width390: 'phone-device' } },
  { ...phone, key: 'm-390-swipe', state: { mbar: 'claude', mtab: 'list' }, ready: '#app.m .m-tabs', probe: { width390: 'phone-swipe' } },
  { ...phone, key: 'm-390-settings', state: { mtab: 'me' }, ready: '#app.m .m-pager .m-search', probe: { width390: 'phone-settings' } },
  { ...desk, key: 'list-390-roster', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'roster' } },
  { ...desk, key: 'list-390-chat', state: { partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: { width390: 'chat' } },
  { ...desk, key: 'list-390-chat-ops', state: { partnerTab: true, chatMsgs: true }, ready: '#app.win .chat-area .m-chathead', probe: { width390: 'chat-ops' } },
  { ...desk, key: 'list-390-settings', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'settings' } },
  { ...desk, key: 'list-390-inner', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'inner' } },
  { ...desk, key: 'list-390-notice', state: { dnotice: 'merged' }, ready: '#app.win .m-tabs button[data-tab="notice"]', probe: { width390: 'notice' } },
  { ...desk, key: 'list-390-plus', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'plus' } },
  { ...desk, key: 'list-390-swipe', state: { partnerTab: true }, ready: '#app.win .m-tabs', probe: { width390: 'swipe' } },
  { ...desk, key: 'list-390-account', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'account' } },
  { ...desk, key: 'list-390-device', state: { munread: true }, ready: '#app.win .buddy', probe: { width390: 'device' } },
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
  ${STRUCTURE_JS}
  const expected = ${JSON.stringify(EXPECTED_STRUCTURE)};
  const skinKey = skin || 'aero';
  if (kind === 'phone-chat') {
    await until(() => !structureWhy('chat', expected.chat[skinKey].phone), 30);
    const why = structureWhy('chat', expected.chat[skinKey].phone);
    return why ? { ok: false, why: '手機對話頁' + why } : { ok: true, why: '' };
  }
  if (kind === 'phone-plus') {
    const rosterWhy = structureWhy('roster', expected.roster[skinKey].phone);
    if (rosterWhy) return { ok: false, why: '手機名單頁' + rosterWhy };
    q('.m-head .m-plus-wrap > button')?.click();
    if (!await until(() => shown(q('.m-plus-menu')))) return { ok: false, why: '手機夥伴頁右上角「＋」選單沒有打開' };
    const why = structureWhy('plus', expected.plus[skinKey].phone);
    q('.m-plus-back')?.click();
    await until(() => !shown(q('.m-plus-menu')));
    return why ? { ok: false, why: '手機「＋」選單' + why } : { ok: true, why: '' };
  }
  if (kind === 'phone-settings') {
    const why = structureWhy('settings', expected.settings[skinKey].phone);
    if (why) return { ok: false, why: '手機設定首頁' + why };
    const row = [...document.querySelectorAll('.m-set-list .m-row-btn')].find(b => b.textContent.includes('個人'));
    if (!row) return { ok: false, why: '手機設定首頁找不到「個人」列' };
    row.click();
    if (!await until(() => shown(q('.m-fourth .m-head')))) return { ok: false, why: '手機設定內頁沒有頁頭' };
    await until(() => !structureWhy('inner', expected.inner[skinKey].phone), 30);
    const innerWhy = structureWhy('inner', expected.inner[skinKey].phone);
    q('.m-fourth .m-head button[aria-label="返回"]')?.click();
    await until(() => shown(q('.m-set-list')));
    await sleep(400);
    return innerWhy ? { ok: false, why: '手機設定內頁' + innerWhy } : { ok: true, why: '' };
  }
  if (kind === 'phone-notice') {
    await until(() => !structureWhy('notice', expected.notice[skinKey].phone), 30);
    const why = structureWhy('notice', expected.notice[skinKey].phone);
    return why ? { ok: false, why: '手機通知頁' + why } : { ok: true, why: '' };
  }
  if (kind === 'phone-swipe') {
    const el = [...document.querySelectorAll('.m-pg .m-buddy')].find(shown) || q('.m-pager-wrap');
    if (!el) return { ok: false, why: '手機左右滑情境找不到可拖的夥伴列' };
    const mk = (type, x, y) => { const t = new Touch({ identifier: 9, target: el, clientX: x, clientY: y }); return new TouchEvent(type, { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }) };
    el.dispatchEvent(mk('touchstart', 300, 400));
    for (const x of [270, 240, 210, 180]) { el.dispatchEvent(mk('touchmove', x, 400)); await sleep(40) }
    await sleep(80);
    const why = structureWhy('swipe', expected.swipe[skinKey].phone);
    el.dispatchEvent(mk('touchend', 180, 400));
    await until(() => !q('.m-pager')?.classList.contains('dragging') && !q('.m-pager')?.classList.contains('moving'), 30);
    return why ? { ok: false, why: '手機左右滑' + why } : { ok: true, why: '' };
  }
  if (kind === 'phone-account' || kind === 'phone-device') {
    const page = kind === 'phone-account' ? 'account' : 'device';
    const rowName = page === 'account' ? '帳號' : '設備';
    const row = [...document.querySelectorAll('.m-set-list .m-row-btn')].find(b => shown(b) && b.textContent.includes(rowName));
    if (!row) return { ok: false, why: '手機設定首頁找不到「' + rowName + '」列' };
    row.click();
    if (page === 'device') {
      if (!await until(() => [...document.querySelectorAll('.m-dv-row')].some(r => shown(r) && r.textContent.includes('辦公室')))) return { ok: false, why: '手機設備列表找不到辦公室' };
      const devRow = [...document.querySelectorAll('.m-dv-row')].find(r => shown(r) && r.textContent.includes('辦公室'));
      const detailBtn = [...devRow.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情'); if (!detailBtn) return { ok: false, why: '辦公室那列沒有「詳情」鈕' }; detailBtn.click();
    }
    await until(() => !structureWhy(page, expected[page][skinKey].phone), 30);
    const why = structureWhy(page, expected[page][skinKey].phone);
    return why ? { ok: false, why: '手機' + (page === 'account' ? '帳號頁' : '設備詳情') + why } : { ok: true, why: '' };
  }
  const tabs = () => [...document.querySelectorAll('.list-pane .m-tabs button[data-tab]')];
  const tabOf = k => tabs().find(b => b.getAttribute('data-tab') === k);
  const labels = () => tabs().map(b => b.querySelector('span')?.textContent.trim());
  const px = () => { const a = q('#app'); const v = a && a.__vue_app__; const c = v && v._container && v._container._vnode && v._container._vnode.component; return c && c.proxy };
  const trackSettled = () => { const p = q('.nsw-pager'); return !p || (!p.classList.contains('dragging') && !p.classList.contains('moving')) };
  const headInView = sel => { const h = q(sel); if (!shown(h)) return false; const r = h.getBoundingClientRect(); return r.left >= -1 && r.right <= window.innerWidth + 1 };
  const waitSettled = sel => until(() => trackSettled() && headInView(sel));
  if (['settings', 'inner', 'account', 'device'].includes(kind)) {
    tabOf('me')?.click();
    if (!await until(() => shown(q('.nf-home')))) return { ok: false, why: '窄版點「設定」後沒有看到設定首頁' };
    await waitSettled('.nsw-pg[data-page="settings"] .m-head');
  }
  if (kind === 'inner') {
    const api = px();
    if (!api?.narrowFourth?.open({ kind: 'setting', cat: 'me' })) return { ok: false, why: '窄版內頁開不起來' };
    if (!await until(() => shown(q('.nf-host .m-head')))) return { ok: false, why: '窄版內頁沒有手機頁頭' };
    await waitSettled('.nf-host .m-head');
  }
  if (kind === 'account' || kind === 'device') {
    const rowName = kind === 'account' ? '帳號' : '設備';
    const row = [...document.querySelectorAll('.nf-home .m-row-btn, .m-set-list .m-row-btn')].find(b => shown(b) && b.textContent.includes(rowName));
    if (!row) return { ok: false, why: '窄版設定首頁找不到「' + rowName + '」列' };
    row.click();
    if (kind === 'device') {
      if (!await until(() => [...document.querySelectorAll('.m-dv-row')].some(r => shown(r) && r.textContent.includes('辦公室')))) return { ok: false, why: '窄版設備列表找不到辦公室' };
      const devRow = [...document.querySelectorAll('.m-dv-row')].find(r => shown(r) && r.textContent.includes('辦公室'));
      const detailBtn = [...devRow.querySelectorAll('button')].find(b => b.textContent.trim() === '詳情'); if (!detailBtn) return { ok: false, why: '辦公室那列沒有「詳情」鈕' }; detailBtn.click();
    }
    await until(() => shown(q('.nf-host .m-head')));
    await waitSettled('.nf-host .m-head');
  }
  if (kind === 'notice') {
    tabOf('notice')?.click();
    const bubbles = () => document.querySelectorAll('.shell > .list-pane .content .m-chat .msg .m-body').length;
    if (!await until(() => bubbles() >= 4, 40)) return { ok: false, why: '窄視窗按「通知」後沒有看到通知頁的氣泡，實際 ' + bubbles() + ' 則' };
    await waitSettled('.nsw-pg[data-page="notice"] .m-head');
  }
  if (kind === 'plus') {
    q('.nsw-pg[data-page="partners"] .m-head .m-plus-wrap > button')?.click();
    if (!await until(() => shown(q('.m-plus-menu')))) return { ok: false, why: '窄版夥伴頁右上角「＋」選單沒有打開' };
    const items = [...document.querySelectorAll('.m-plus-menu button')].map(b => b.textContent.trim());
    if (items.join('|') !== '建立群組|加入群組／貼邀請碼|開新夥伴') return { ok: false, why: '「＋」選單三項不對：' + items.join('|') };
  }
  if (tabs().length !== 4) return { ok: false, why: '窄版手機分頁列應有 4 格，實際 ' + tabs().length };
  if (kind === 'swipe') {
    tabOf('list')?.click();
    if (!await until(() => shown(q('.nsw-pg[data-page="partners"] .buddy')))) return { ok: false, why: '窄版左右滑情境回不到夥伴頁' };
    const el = q('.nsw-pg[data-page="partners"] .buddy');
    const mk = (type, x, y) => { const t = new Touch({ identifier: 9, target: el, clientX: x, clientY: y }); return new TouchEvent(type, { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }) };
    el.dispatchEvent(mk('touchstart', 300, 400));
    for (const x of [270, 240, 210, 180]) { el.dispatchEvent(mk('touchmove', x, 400)); await sleep(40) }
    await sleep(80);
    const peek = q('.chat-area').getBoundingClientRect();
    if (!(peek.left > 60 && peek.left < 330)) return { ok: false, why: '390 拖到一半隔壁對話頁沒有露出來，左緣 ' + peek.left };
  }
  const want = ['inner', 'account', 'device'].includes(kind) ? null : '夥伴|對話|設定|通知';
  if (want && labels().join('|') !== want) return { ok: false, why: '窄版分頁字或順序不對：' + labels().join('|') };
  if (['inner', 'account', 'device'].includes(kind) && (labels()[3] === '通知' || !labels()[3])) return { ok: false, why: '內頁開著時第四格應換成內頁標題，實際「' + labels()[3] + '」' };
  if (shown(q('.list-pane > .me')) || shown(q('.list-pane > .top-tabs'))) return { ok: false, why: '窄版還看得到電腦的「我」區塊或上方分頁列' };
  if (shown(q('.list-pane .rail'))) return { ok: false, why: '窄版左邊還留著設備小頁籤，手機預設沒有' };
  const ghead = [...document.querySelectorAll('.list-pane .list .g-head')].find(shown);
  if (ghead) { const gs = getComputedStyle(ghead); if (gs.fontSize !== '16px' || Number(gs.fontWeight) < 700) return { ok: false, why: '窄版分組標題字體沒對齊手機粗體大字：' + gs.fontSize + '／' + gs.fontWeight }; }
  if (kind === 'roster') {
    const heads = [...document.querySelectorAll('.list-pane .list .g-head')].filter(shown).map(e => e.textContent);
    if (!heads.some(t => t.includes('辦公室')) || !heads.some(t => t.includes('書房電腦'))) return { ok: false, why: '窄版名單沒同時列全部設備分組：' + heads.join('／') };
    const nicks = [...document.querySelectorAll('.list-pane .list .b-nick')].filter(shown).map(e => e.textContent.trim());
    if (!nicks.includes('demo') || !nicks.includes('阿明')) return { ok: false, why: '窄版名單沒同時看得到兩台設備的夥伴：' + nicks.join('／') };
    const input = q('.list-pane .search input');
    if (!shown(input)) return { ok: false, why: '窄版夥伴頁看不到搜尋框' };
    const cs = getComputedStyle(input);
    if (input.getBoundingClientRect().height < 44 || parseFloat(cs.borderTopLeftRadius) < 22) return { ok: false, why: '窄版搜尋框沒對齊手機圓角框：高 ' + Math.round(input.getBoundingClientRect().height) + '、圓角 ' + cs.borderTopLeftRadius };
    if (shown(q('.list-pane .search .search-in'))) return { ok: false, why: '窄版搜尋框右邊還留著電腦版放大鏡鈕，手機是簡單圓角框' };
  }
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
  if ((kind === 'chat' || kind === 'chat-ops') && skin === 'line') {
    if (shown(tabsEl)) return { ok: false, why: 'LINE 窄版對話頁應藏起分頁列，照手機' };
  } else if (!shown(tabsEl)) return { ok: false, why: '窄版看不到手機分頁列' };
  else if (skin === 'line' && kind !== 'chat') {
    if (tabsEl.getBoundingClientRect().bottom < window.innerHeight - 4) return { ok: false, why: 'LINE 窄版分頁列不在底部，實際 bottom ' + Math.round(tabsEl.getBoundingClientRect().bottom) + '／視窗高 ' + window.innerHeight };
    if (tabsEl.getBoundingClientRect().height < 50) return { ok: false, why: 'LINE 窄版分頁列不是底部有字的高度' };
  } else if (tabsEl.getBoundingClientRect().top > tr.bottom + 2) return { ok: false, why: '窄版分頁列不在手機框最上面，實際 top ' + Math.round(tabsEl.getBoundingClientRect().top) + '，外層標題列底 ' + Math.round(tr.bottom) };
  const headPage = kind === 'settings' ? 'settings' : 'partners';
  const head = (kind === 'chat' || kind === 'chat-ops') ? q('.chat-area .m-head') : ['inner', 'account', 'device'].includes(kind) ? q('.nf-host .m-head') : kind === 'notice' ? q('.nsw-pg[data-page="notice"] .m-head') : q('.nsw-pg[data-page="' + headPage + '"] .m-head');
  if (!shown(head)) return { ok: false, why: '窄版這一頁沒有手機頁頭' };
  const headRect = head.getBoundingClientRect();
  if (kind === 'swipe') {
    if (!q('.nsw-pager')?.classList.contains('dragging')) return { ok: false, why: '390 左右滑量頁頭時軌道不在拖動中' };
    if (headRect.left < -150 || headRect.left > -90) return { ok: false, why: '390 拖 120px 時夥伴頁頭左緣應跟手約 -120，實際 ' + Math.round(headRect.left) };
  } else if (headRect.left < -1 || headRect.right > window.innerWidth + 1) return { ok: false, why: '窄版頁頭不在視窗內：左 ' + Math.round(headRect.left) + '、右 ' + Math.round(headRect.right) };
  const hr = head.getBoundingClientRect(), br = bar.getBoundingClientRect();
  if (br.bottom > hr.top + 2) return { ok: false, why: '視窗鈕疊進頁頭：鈕底 ' + Math.round(br.bottom) + '，頁頭頂 ' + Math.round(hr.top) };
  if (kind === 'roster' || kind === 'plus') {
    const plus = q('.nsw-pg[data-page="partners"] .m-head .m-plus-wrap > button');
    if (!shown(plus) || plus.getBoundingClientRect().right > hr.right + 2 || plus.getBoundingClientRect().right < hr.right - 60) return { ok: false, why: '「＋」不在夥伴頁頁頭右側' };
  }
  if (kind === 'settings' && head.querySelector('.m-title')?.textContent.trim() !== '設定') return { ok: false, why: '設定首頁頁頭標題不對' };
  if (['inner', 'account', 'device'].includes(kind) && !shown(head.querySelector('button[aria-label="返回"]'))) return { ok: false, why: '內頁頁頭沒有返回鈕' };
  if (kind === 'chat-ops') {
    const opener = () => [...document.querySelectorAll('.chat-area .m-chathead .m-head-more, .chat-area .m-chathead .m-plate')].find(shown);
    if (!await until(opener)) return { ok: false, why: '窄版對話頁沒有打開選單的入口' };
    opener().click();
    const cancel = () => [...document.querySelectorAll('.m-ops .m-ops-cancel')].find(shown);
    if (!await until(() => shown(q('.m-ops .m-ops-panel')) && cancel())) return { ok: false, why: '窄版按「⋯」或名牌沒有升起選單，或選單沒有「取消」' };
    if (cancel().textContent.trim() !== '取消') return { ok: false, why: '選單底部那顆不是「取消」：' + cancel().textContent.trim() };
  }
  if (['chat', 'plus', 'roster', 'settings', 'inner', 'account', 'device', 'notice', 'swipe'].includes(kind)) {
    await until(() => !structureWhy(kind, expected[kind][skinKey].narrow), 30);
    const why = structureWhy(kind, expected[kind][skinKey].narrow);
    const names = { chat: '對話頁', plus: '「＋」選單', roster: '名單頁', settings: '設定首頁', inner: '設定內頁', account: '帳號頁', device: '設備詳情', notice: '通知頁', swipe: '左右滑' };
    if (why) return { ok: false, why: '窄版' + names[kind] + why };
  }
  return { ok: true, why: '' };
})()`

const table = (scenario, base) => {
  if (['phone-account', 'account'].includes(scenario.probe?.width390)) {
    const roster = acctshotsRoster()
    const members = [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] }]
    const me = { ...JSON.parse(base.store_load.values.me ?? '{}'), winMode: 'merged' }
    return { acct_roster: roster, android_acct_roster: roster, relay_list: { members }, store_load: { ...base.store_load, values: { ...base.store_load.values, me: JSON.stringify(me) } } }
  }
  if (scenario.probe?.width390 === 'phone-chat') return { relay_list: { members: CHAT_MEMBERS }, android_launchers: CHAT_LAUNCHERS, relay_launchers: CHAT_LAUNCHERS }
  if (!['roster', 'settings', 'inner', 'plus', 'chat', 'account', 'device'].includes(scenario.probe?.width390)) return undefined
  const me = { ...JSON.parse(base.store_load.values.me ?? '{}'), winMode: 'merged' }
  if (scenario.probe.width390 === 'chat' && me.session) {
    me.session = { ...me.session, tabs: [{ id: fid('Q', 'demo') }], active: { id: fid('Q', 'demo') } }
  }
  const t = { store_load: { ...base.store_load, values: { ...base.store_load.values, me: JSON.stringify(me) } } }
  if (scenario.probe.width390 === 'chat') { t.relay_list = { members: CHAT_MEMBERS }; t.relay_launchers = CHAT_LAUNCHERS; t.android_launchers = CHAT_LAUNCHERS }
  if (scenario.probe.width390 === 'roster') t.relay_list = { members: [
    { id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: '小工', status: 'idle', cwd_label: 'work' }] },
    { id: 'R', name: '書房電腦', agents: [{ name: '阿明', status: 'idle', cwd_label: 'home' }] },
  ] }
  return t
}

export default {
  key: 'width390',
  kind: '390 寬窄版手機框',
  source,
  scenarios,
  table,
}
