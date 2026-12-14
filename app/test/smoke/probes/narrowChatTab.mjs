import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { EMPTY_CHAT_TEXT } from '../../../ui/lib/mobile/mobile-ops.mjs'

const COMMON_JS = `${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const list = () => document.querySelector('.shell > .list-pane');
  const backBtn = () => document.querySelector('.chat-area .m-chathead .m-back');
  const onList = () => listShown(list()) && !shown(backBtn());
  const onChat = () => !listShown(list()) && shown(backBtn());
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const topKey = () => ({ list: 'partners', chats: 'chats', me: 'settings', notice: 'notice', page: 'notice' })[document.querySelector('.list-pane .m-tabs button.on')?.getAttribute('data-tab')] || '';
  const tab = key => document.querySelector('.list-pane .m-tabs button[data-tab="' + (({ partners: 'list', settings: 'me' })[key] || key) + '"]');
  const chatList = () => [...document.querySelectorAll('.chat-list')].find(shown);`

const openedSource = () => `(async () => {
  try {
  ${COMMON_JS}
  const openedId = () => { const a = document.querySelector('#app'); const v = a && a.__vue_app__; const c = v && v._container && v._container._vnode && v._container._vnode.component; return (c && c.proxy && c.proxy.ui && c.proxy.ui.active) || '' };
  if (!await until(onChat)) return { ok: false, why: '窄視窗一開始應停在對話（有記住的分頁）' };
  if (topKey() !== 'chats') return { ok: false, why: '右邊顯示對話時分頁要亮「對話」，實際 ' + topKey() };
  backBtn().click();
  if (!await until(() => onList() && topKey() === 'partners')) return { ok: false, why: '從對話返回應停在「夥伴」，實際 ' + topKey() };
  const heads = () => [...list().querySelectorAll('.list .g-head')].filter(shown);
  if (!await until(() => heads().some(h => h.textContent.includes('群組對話')))) return { ok: false, why: '窄版「夥伴」名單看不到「群組對話」那一組：' + heads().map(h => h.textContent.trim()).join('、') };
  const own = () => { const h = heads().find(x => !/群組對話|未讀|已封存/.test(x.textContent)); return h && h.parentElement.querySelector('.buddy:not(.term-buddy)') };
  let buddy = own();
  for (const r of [...list().querySelectorAll('.rail .rtab.dev')]) { if (buddy) break; r.click(); await sleep(150); buddy = own() }
  if (!buddy) return { ok: false, why: '名單裡找不到夥伴可以點' };
  buddy.click();
  if (!await until(onChat)) return { ok: false, why: '點夥伴沒有切到對話' };
  const lastId = openedId();
  if (!lastId) return { ok: false, why: '點了夥伴卻沒有開著的對話' };
  for (const from of ['partners', 'settings', 'notice']) {
    backBtn().click();
    if (!await until(onList)) return { ok: false, why: '按返回沒有回到名單' };
    tab(from).click();
    if (!await until(() => topKey() === from)) return { ok: false, why: '換不到分頁 ' + from };
    tab('chats').click();
    if (!await until(onChat)) return { ok: false, why: '在「' + from + '」點「對話」沒有直接進對話' };
    if (openedId() !== lastId) return { ok: false, why: '點「對話」開的不是最後聊的那一則：要 ' + lastId + '，實際 ' + openedId() };
    if (chatList()) return { ok: false, why: '窄版不該出現對話清單' };
    tab('chats').click(); await sleep(200);
    if (!onChat() || openedId() !== lastId) return { ok: false, why: '已經在看那一則時再點「對話」不該換畫面' };
  }
  backBtn().click();
  if (!await until(() => onList() && topKey() === 'partners')) return { ok: false, why: '從「對話」開的那一則返回應停在「夥伴」，實際 ' + topKey() };
  tab('settings').click();
  const row = () => [...document.querySelectorAll('.nf-home .m-set-list .m-row-btn')].find(shown);
  if (!await until(row)) return { ok: false, why: '設定分頁沒有任何一列' };
  row().click();
  if (!await until(() => shown(document.querySelector('.nf-host')))) return { ok: false, why: '點設定的一列沒有開出內頁' };
  tab('chats').click();
  if (!await until(() => onChat() && !document.querySelector('.nf-host'))) return { ok: false, why: '內頁開著時點「對話」應收起內頁並進對話' };
  if (openedId() !== lastId) return { ok: false, why: '內頁開著時點「對話」開的不是最後聊的那一則：' + openedId() };
  if (!history.state || history.state.asnNarrow !== 'narrow-chat') return { ok: false, why: '進對話後記錄上應是對話那一筆（state ' + JSON.stringify(history.state) + '）' };
  backBtn().click();
  if (!await until(() => onList() && topKey() === 'partners' && heads().some(h => h.textContent.includes('群組對話')))) return { ok: false, why: '最後應停在有「群組對話」的「夥伴」名單' };
  ${OK_CATCH_END_JS}`

const emptySource = () => `(async () => {
  try {
  ${COMMON_JS}
  if (!await until(() => onList() && shown(tab('chats')))) return { ok: false, why: '沒有開著的對話時應停在名單' };
  tab('chats').click();
  const hint = () => [...list().querySelectorAll('.nsw-pg[data-page="chats"] .empty-list')].find(e => shown(e) && e.getBoundingClientRect().left >= -1 && e.getBoundingClientRect().right <= window.innerWidth + 1);
  if (!await until(() => topKey() === 'chats' && hint())) return { ok: false, why: '一次都沒聊過時，「對話」分頁要顯示提示' };
  if (hint().textContent.trim() !== ${JSON.stringify(EMPTY_CHAT_TEXT)}) return { ok: false, why: '提示文字要和手機同一句，實際 ' + hint().textContent.trim() };
  if (chatList()) return { ok: false, why: '窄版不該出現對話清單' };
  ${OK_CATCH_END_JS}`

const scene = (name, probe, state, ready) => ({ name, page: 'pages/list/list.html', width: 390, height: 780, state: { signedIn: true, ...state }, ready, probe: { narrowChatTab: probe }, shot: `${name}.png` })

export default {
  key: 'narrowChatTab',
  kind: '電腦窄版「對話」分頁檢查',
  source: probe => (probe.narrowChatTab === 'empty' ? emptySource() : openedSource()),
  scenarios: [
    scene('list-narrow-chat-tab', 'opened', { partnerTab: true, groupTab: true }, '#app.win .chat-area .m-chathead .m-back'),
    scene('list-narrow-chat-tab-modern', 'opened', { partnerTab: true, groupTab: true, skin: 'modern' }, '#app.win .chat-area .m-chathead .m-back'),
    scene('list-narrow-chat-tab-empty', 'empty', { dnotice: 'narrow' }, '#app.win .m-tabs button[data-tab="chats"]'),
  ],
}
