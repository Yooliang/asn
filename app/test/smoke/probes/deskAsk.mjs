import { OK_END_JS, PAGE_OVERFLOW_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { LTERM_NODE, LTERM_PARTNERS, DTERM_ME, DTERM_MEMBERS, DTERM_NODE } from '../smoke-desk-term.mjs'
import { storeWithMe } from '../smoke-me.mjs'
import { PID } from '../smoke-codes.mjs'

const HASH = 'f'.repeat(64)
const ID = '11111111-2222-3333-4444-55555555555b'
const TEXT = 'Bash command\n  npm run build\nDo you want to proceed?'
const FULL = [{ n: 1, label: 'Yes', kind: 'allow_once' }, { n: 2, label: "Yes, and don't ask again", kind: 'allow_always' }, { n: 3, label: 'No', kind: 'deny' }]
const offer = { window_name: 'demo', prompt_text: TEXT, complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], options_full: FULL, risk: { codes: [], uncertain: false }, hash: HASH }
const LONG = [{ n: 1, label: 'Yes', kind: 'allow_once' }, { n: 2, label: "Yes, and don't ask again for npm run build:* commands in /home/demo/projects/a-rather-long-folder-name/app", kind: 'allow_always' }, { n: 3, label: `No, ${'x'.repeat(120)}`, kind: 'deny' }]
const ASKED = { prompt_text: '要用哪一種資料庫？', options: [], options_full: [{ n: 1, label: 'PostgreSQL', kind: 'other' }, { n: 2, label: 'SQLite', kind: 'other' }], options_typed: [{ n: 3, label: 'Type your answer here' }] }
const CHAT_ID = `${LTERM_NODE}/${LTERM_PARTNERS.demo}`
const LOGIN = { window_name: 'demo', prompt_text: '需要登入', complete: true, options: [{ n: 1, label: '登入' }], options_full: [{ n: 1, label: '登入', kind: 'other' }], risk: { codes: [], uncertain: false }, hash: HASH }
const LOGIN_BOX = `
  const b = await until(box);
  if (!b) return bad('停在登入的夥伴，對話裡沒有出框');
  if (!b.textContent.includes('需要登入')) return bad('框的內容不對：' + b.textContent.slice(0, 60));
  await sleep(900);
  if (opts().length !== 1 || !opts()[0].textContent.includes('登入') || !inView()) return bad('應該只有「登入」一顆：' + opts().map(x => x.textContent).join('、'));
  if (opts()[0].classList.contains('m-hold')) return bad('登入要點一下就算');
  opts()[0].click();`

const START = `
  ${SLEEP_JS}
  const bad = why => ({ ok: false, why });
  const calls = cmd => (globalThis.__smokeCalls || []).filter(c => c[0] === cmd);
  const shown = el => !!el && el.getClientRects().length > 0;
  const box = () => [...document.querySelectorAll('.chatpane .msgs .asn-askbox')].find(shown) || null;
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const opts = () => [...(box()?.querySelectorAll('.m-term-opt') || [])];
  // 框和三顆選項都在對話看得到的範圍裡
  const inView = () => { const area = box().closest('.msgs').getBoundingClientRect(); return opts().every(x => { const r = x.getBoundingClientRect(); return r.height > 0 && r.top >= area.top - 1 && r.bottom <= area.bottom + 1 && r.right <= window.innerWidth + 1 }) };`

const OWN = `
  const b = await until(box);
  if (!b) return bad('自己這台的夥伴在問，對話裡沒有出框');
  if (!b.textContent.includes('demo 等待選擇') || !b.textContent.includes('npm run build')) return bad('框的內容不對：' + b.textContent.slice(0, 60));
  await sleep(900);   // 等延遲啟用
  if (opts().length !== 3) return bad('應該有三顆選項：' + opts().length);
  if (!opts()[1].classList.contains('m-hold')) return bad('「不再詢問」那顆也要按住');
  if (!inView()) return bad('有選項在看得到的範圍外');
  const bg = getComputedStyle(opts()[0]).backgroundColor, r = opts()[0].getBoundingClientRect();
  if (r.height < 24 || r.width < 80) return bad('按鈕沒有樣式：' + Math.round(r.width) + '×' + Math.round(r.height) + ' ' + bg);
  opts()[1].click();
  await sleep(300);
  if (calls('partner_ask_choose').length) return bad('「不再詢問」點一下就送出了');
  if (calls('perm_req_list').length || calls('perm_req_decide').length) return bad('自己這台的框不該問後台');`

const PRESS = `
  opts()[0].click();
  globalThis.__smokeOverride = { partner_ask_offer: null };   // 送出後畫面上的框沒了
  if (!await until(() => calls('partner_ask_choose').length, 30)) return bad('按「同意」沒有送出');
  const a = calls('partner_ask_choose')[0][1] || {};
  if (calls('partner_ask_choose').length !== 1 || a.n !== 1 || a.hash !== '${HASH}' || a.partnerId !== '${LTERM_PARTNERS.demo}') return bad('送出的內容不對：' + JSON.stringify(a));
  if (!await until(() => !box())) return bad('送出後框沒收掉');
  if (calls('perm_req_decide').length) return bad('自己這台的框送到後台去了');`

const FLOWS = {
  // 截圖停在框上：只看不按
  show: OWN,
  own: `${OWN}${PRESS}
  if (!await until(() => (document.querySelector('.chatpane .msgs')?.textContent || '').includes('已同意'))) return bad('對話裡沒有留下「已同意」那一行');`,
  chat: `
  if (SKIN) document.documentElement.dataset.skin = SKIN;   // 分開視窗的外觀由名單視窗記在本機，單開這一頁要自己設
  const push = p => { for (const fn of (globalThis.__smokeListeners?.['asn:state'] || [])) fn({ event: 'asn:state', payload: p }) };
  if (!await until(() => (globalThis.__smokeListeners?.['asn:state'] || []).length)) return bad('分開視窗沒有訂名單快照');
  push({ friends: [{ id: '${CHAT_ID}', nick: 'demo', agent: 'demo', partnerId: '${LTERM_PARTNERS.demo}', node: 'P', status: 'online', unread: 0, psm: '', cwd_label: 'demo' }], me: { nick: '我', status: 'online' }, selfNode: 'P', windowName: '', ui: {}, signedIn: true });
  ${OWN}`,
  remote: `
  const b = await until(box);
  if (!b) return bad('別台的夥伴在問，對話裡沒有出框');
  await sleep(900);
  if (opts().length !== 3 || !inView()) return bad('選項沒有齊或看不到：' + opts().length);
  if (opts().some(x => getComputedStyle(x).minHeight !== '28px')) return bad('寬版框裡的按鈕要用共用按鈕的電腦版高度（28px）：' + opts().map(x => getComputedStyle(x).minHeight).join('、'));
  if (calls('partner_ask_offer').length) return bad('別台的夥伴不該問這台的程式');
  opts()[0].click();
  if (!await until(() => calls('perm_req_decide').length, 30)) return bad('按了沒有走後台');
  const a = calls('perm_req_decide')[0][1] || {};
  if (a.id !== '${ID}' || a.choiceN !== 1 || a.hash !== '${HASH}') return bad('送出的內容不對：' + JSON.stringify(a));
  if (calls('partner_ask_choose').length) return bad('別台的框送到本機去了');`,
  narrow: `
  if (!await until(box)) return bad('窄版對話裡沒有出框');
  await sleep(900);
  if (opts().length !== 3) return bad('應該有三顆選項：' + opts().length);
  const low = [...box().querySelectorAll('.m-term-opt')].filter(shown).map(x => Math.round(x.getBoundingClientRect().height)).filter(h => h < 40);
  if (low.length) return bad('窄版框裡的按鈕要用共用按鈕的手機高度（40）：' + low.join('、'));`,
  long: `
  if (!await until(box)) return bad('對話裡沒有出框');
  await sleep(900);
  if (opts().length !== 3) return bad('應該有三顆選項：' + opts().length);
  for (const x of opts()) {
    const t = x.querySelector('.m-opt-t').getBoundingClientRect(), r = x.getBoundingClientRect();
    if (t.left < r.left || t.right > r.right || t.top < r.top || t.bottom > r.bottom) return bad('選項的字被切掉：' + x.textContent.slice(0, 30) + ' 字 ' + Math.round(t.width) + '×' + Math.round(t.height) + '，按鈕 ' + Math.round(r.width) + '×' + Math.round(r.height));
  }
  const h = opts().map(x => Math.round(x.getBoundingClientRect().height)), low = window.innerWidth > 500 ? 28 : 40;
  if (h[0] !== low) return bad('短的選項要照舊 ' + low + ' 高：' + h[0]);
  if (h[1] <= low || h[2] <= low) return bad('長的選項要換行變高：' + h.join('、'));`,
  typed: `
  if (!await until(box)) return bad('對話裡沒有出框');
  await sleep(900);
  if (opts().length !== 3 || !inView()) return bad('選項沒有齊或看不到：' + opts().length);
  if (opts().map(x => x.disabled).join() !== 'false,false,true') return bad('只有要打字的那一項不能按：' + opts().map(x => x.disabled).join());
  const why = opts()[2].querySelector('.m-opt-note');
  if (!shown(why) || !why.textContent.includes('自己打字')) return bad('沒寫為什麼不能按');
  opts()[2].click();
  await sleep(300);
  if (calls('partner_ask_choose').length || calls('perm_req_decide').length) return bad('要打字的那一項被送出去了');`,
  term: `
  if (!await until(box)) return bad('對話裡沒有出框');
  const term = await until(() => [...document.querySelectorAll('.chatpane .actionbar .abtn')].find(x => shown(x) && x.getAttribute('aria-label') === '終端' && x.getAttribute('aria-disabled') !== 'true'));
  if (!term) return bad('按鈕列沒有「終端」');
  term.click();
  if (!await until(() => !box())) return bad('看終端時框還在');`,
  login: `${LOGIN_BOX}
  if (!await until(() => calls('partner_ask_choose').length, 30)) return bad('按「登入」沒有送出');
  if (calls('partner_ask_choose')[0][1].n !== 1 || calls('perm_req_decide').length) return bad('送錯地方：' + JSON.stringify(calls('partner_ask_choose')[0][1]));`,
  loginRemote: `${LOGIN_BOX}
  if (!await until(() => calls('perm_req_decide').length, 30)) return bad('按「登入」沒有走後台');
  if (calls('perm_req_decide')[0][1].choiceN !== 1 || calls('partner_ask_choose').length) return bad('別台的登入送到本機去了');`,
}

const own = (name, flow, extra = {}) => ({ name, page: 'pages/list/list.html', state: { signedIn: true, dtermLocal: true, deskAsk: 'own', ...extra }, ready: '#app.win .chatpane .actionbar', probe: { deskAsk: flow }, shot: `${name}.png` })
// 分開視窗只有 Aero 那個留截圖：每多一組「頁面×寬度×外觀」，限量比對時別組就少一張
const narrow = (name, extra = {}) => ({ name, page: 'pages/list/list.html', width: 390, height: 780, state: { signedIn: true, deskAsk: 'remote', partnerTab: true, chatMsgs: true, ...extra }, ready: '#app.win .chat-area .m-chathead', probe: { deskAsk: 'narrow', skin: extra.skin ?? '' }, ...(extra.skin ? {} : { shot: `${name}.png` }) })
const chat = (name, extra = {}) => ({ name, page: `pages/chat/chat.html?id=${encodeURIComponent(CHAT_ID)}`, state: { signedIn: true, dtermLocal: true, deskAsk: 'own', ...extra }, ready: '#app.win', probe: { deskAsk: 'chat', skin: extra.skin ?? '' }, ...(extra.skin ? {} : { shot: `${name}.png` }) })

export default {
  key: 'deskAsk',
  kind: '電腦對話裡的選項框檢查',
  source: probe => `(async () => {const SKIN = ${JSON.stringify(probe.skin ?? '')};${START}${FLOWS[probe.deskAsk]}
  ${PAGE_OVERFLOW_JS}
  ${OK_END_JS}`,
  scenarios: [
    own('list-askbox', 'show'),
    own('list-askbox-modern', 'show', { skin: 'modern' }),
    own('list-askbox-line', 'show', { skin: 'line' }),
    own('list-askbox-press', 'own'),
    own('list-askbox-term', 'term'),
    { ...own('list-askbox-long', 'long', { deskAskLong: true }), width: 800 },
    { ...narrow('list-askbox-narrow-long', { deskAskLong: true }), probe: { deskAsk: 'long' } },
    own('list-askbox-typed', 'typed', { deskAskTyped: true }),
    { ...narrow('list-askbox-narrow-typed', { deskAskTyped: true }), probe: { deskAsk: 'typed' } },
    chat('chat-askbox'),
    chat('chat-askbox-modern', { skin: 'modern' }),
    chat('chat-askbox-line', { skin: 'line' }),
    narrow('list-askbox-narrow'),
    narrow('list-askbox-narrow-modern', { skin: 'modern' }),
    narrow('list-askbox-narrow-line', { skin: 'line' }),
    { name: 'list-askbox-remote', page: 'pages/list/list.html', state: { signedIn: true, deskAsk: 'remote' }, ready: '#app.win .chatpane .actionbar', probe: { deskAsk: 'remote' }, shot: 'list-askbox-remote.png' },
    own('list-askbox-login', 'login', { deskAsk: 'login' }),
    { name: 'list-askbox-login-remote', page: 'pages/list/list.html', state: { signedIn: true, deskAsk: 'loginRemote' }, ready: '#app.win .chatpane .actionbar', probe: { deskAsk: 'loginRemote' }, shot: 'list-askbox-login-remote.png' },
  ],
  table: (s, t) => {
    if (s.state?.deskAsk === 'own') return { partner_ask_offer: s.state.deskAskTyped ? { ...offer, ...ASKED } : s.state.deskAskLong ? { ...offer, options_full: LONG } : offer, partner_ask_choose: null, perm_req_list: { requests: [], recent: [] } }
    if (s.state?.deskAsk === 'login') return { partner_ask_offer: LOGIN, partner_ask_choose: null, perm_req_list: { requests: [], recent: [] } }
    if (s.state?.deskAsk === 'remote' || s.state?.deskAsk === 'loginRemote') {
      const login = s.state.deskAsk === 'loginRemote'
      const asked = login ? { ...LOGIN, ask_kind: 'login' } : s.state.deskAskTyped ? { ...ASKED, risk: offer.risk } : { prompt_text: TEXT, options: offer.options, options_full: s.state.deskAskLong ? LONG : FULL, risk: offer.risk }
      const row = { id: ID, node: DTERM_NODE, partner_id: PID(DTERM_NODE, 'demo'), window_name: 'demo', complete: true, body_hash: HASH, expires_at: new Date(Date.now() + 600000).toISOString(), ...asked }
      const members = [{ ...DTERM_MEMBERS[0], agents: [{ ...DTERM_MEMBERS[0].agents[0], detail: login ? '需要登入' : '等你回答：權限' }] }]
      return { relay_list: { members }, store_load: storeWithMe(t, DTERM_ME), perm_req_list: { requests: [row], recent: [] }, perm_req_decide: { ok: true, status: 'decided' } }
    }
    return undefined
  },
}
