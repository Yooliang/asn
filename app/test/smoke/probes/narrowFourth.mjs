import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const narrowFourthProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const px = () => { const a = document.querySelector('#app'); const v = a && a.__vue_app__; const c = v && v._container && v._container._vnode && v._container._vnode.component; return c && c.proxy };
  const list = () => document.querySelector('.shell > .list-pane');
  const backBtn = () => document.querySelector('.chat-area .pane-back, .chat-area .m-chathead .m-back');
  const until = async (f, n = 60) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const tabs = () => [...document.querySelectorAll('.list-pane .m-tabs button[data-tab]')];
  const keyOf = b => ({ list: 'partners', chats: 'chats', me: 'settings', notice: 'notice', page: 'notice' })[b?.getAttribute('data-tab')] || '';
  const slot = () => tabs().find(b => keyOf(b) === 'notice');
  const slotText = () => { const s = slot() && slot().querySelector('span'); return s ? s.textContent.trim() : '' };
  const onKey = () => keyOf(document.querySelector('.list-pane .m-tabs button.on'));
  const host = () => document.querySelector('.nf-host');
  const depth = () => (history.state && history.state.asnNarrow === 'narrow-page' ? history.state.depth : 0);
  const reopened = depth() === 0 && !!history.state && history.state.asnNarrow === 'narrow-chat';
  if (shown(backBtn())) { backBtn().click(); if (!await until(() => listShown(list()) && !shown(backBtn()))) return { ok: false, why: '「‹ 名單」沒有回到名單' } }
  if (!listShown(list())) return { ok: false, why: '一開始應該能回到名單欄' };
  if (tabs().length !== 4) return { ok: false, why: '大分頁應有 4 個，實際 ' + tabs().length };
  const first = onKey();
  if (slotText() !== '通知') return { ok: false, why: '沒有內頁時第 4 格應寫「通知」，實際「' + slotText() + '」' };
  const api = px();
  if (!api || !api.narrowFourth || !api.narrowSet?.guides?.length) return { ok: false, why: '拿不到名單頁的 narrowFourth 或指引清單' };
  const base = history.length - (reopened ? 1 : 0);
  if (api.narrowFourth.open({ kind: 'guide', guide: api.narrowSet.guides[0].key }) !== true) return { ok: false, why: 'open 指引單篇回 false' };
  if (!await until(() => shown(host()))) return { ok: false, why: '開了內頁，內頁位置沒出現' };
  if (history.length !== base + 2 || depth() !== 2) return { ok: false, why: '兩層的內頁應推兩筆記錄（長度 ' + base + ' → ' + history.length + '，depth ' + depth() + '）' };
  const title2 = slotText();
  if (!title2 || title2 === '通知') return { ok: false, why: '內頁開著時第 4 格的字應換成標題，實際「' + title2 + '」' };
  if (title2 !== api.fourthLabel) return { ok: false, why: '第 4 格的字（' + title2 + '）應等於 fourthLabel（' + api.fourthLabel + '）' };
  if (onKey() !== 'notice') return { ok: false, why: '內頁開著時第 4 格應亮起來，實際亮 ' + onKey() };
  if (!shown(document.querySelector('.nf-host .m-head button[aria-label="返回"]'))) return { ok: false, why: '內頁左上應有返回箭頭' };
  if (shown(backBtn()) || shown(document.querySelector('.chat-area .tabbar'))) return { ok: false, why: '內頁不該另開返回列或對話分頁列' };
  if (shown(document.querySelector('.rail'))) return { ok: false, why: '內頁開著時設備頁籤欄不該顯示' };
  if (tabs().length !== 4) return { ok: false, why: '內頁開著時大分頁仍應是 4 個，實際 ' + tabs().length };
  document.querySelector('.nf-host .m-head button[aria-label="返回"]').click();
  if (!await until(() => depth() === 1)) return { ok: false, why: '點返回箭頭應退一層（depth 2 → 1），實際 ' + depth() };
  if (slotText() !== '使用指引') return { ok: false, why: '退到篇目列表，第 4 格應寫「使用指引」，實際「' + slotText() + '」' };
  document.querySelector('.nf-host .m-head button[aria-label="返回"]').click();
  if (!await until(() => !host() && depth() === 0)) return { ok: false, why: '再點返回箭頭應收起內頁並把記錄退乾淨（depth ' + depth() + '）' };
  if (slotText() !== '通知') return { ok: false, why: '收起後第 4 格應變回「通知」，實際「' + slotText() + '」' };
  if (onKey() !== first) return { ok: false, why: '收起後應回到原本亮的分頁 ' + first + '，實際 ' + onKey() };
  const other = tabs().map(keyOf).find(k => k !== 'notice' && k !== 'chats' && k !== first);
  if (api.narrowFourth.open({ kind: 'setting', cat: 'me' }) !== true) return { ok: false, why: 'open 設定的某一項回 false' };
  if (!await until(() => shown(host()) && depth() === 1)) return { ok: false, why: '單層的內頁應推一筆記錄並顯示內頁位置' };
  const title1 = slotText();
  tabs().find(b => keyOf(b) === other).click();
  if (!await until(() => !host() && depth() === 0 && onKey() === other)) return { ok: false, why: '點「' + other + '」應先退掉內頁的記錄再切過去（內頁位置 ' + !!host() + '，depth ' + depth() + '，亮 ' + onKey() + '）' };
  if (slotText() !== title1) return { ok: false, why: '離開內頁後第 4 格的字應留著「' + title1 + '」，實際「' + slotText() + '」' };
  if (api.narrowFourth.open({ kind: 'setting', cat: 'me' }) !== true || !await until(() => shown(host()) && depth() === 1)) return { ok: false, why: '程式換分頁前開內頁沒成功' };
  api.tab = tabs().map(keyOf).find(k => k !== 'notice' && k !== other);
  if (!await until(() => !host() && depth() === 0)) return { ok: false, why: '程式直接換分頁時，內頁應收起並退掉記錄（內頁位置 ' + !!host() + '，depth ' + depth() + '）' };
  if (slotText() !== title1) return { ok: false, why: '程式換分頁後第 4 格的字應留著「' + title1 + '」，實際「' + slotText() + '」' };
  slot().click();
  if (!await until(() => shown(host()) && depth() === 1)) return { ok: false, why: '點第 4 格應切回內頁並把記錄推回去（depth ' + depth() + '）' };
  history.back();
  if (!await until(() => !host() && depth() === 0)) return { ok: false, why: '瀏覽器返回應收起內頁（內頁位置 ' + !!host() + '，depth ' + depth() + '）' };
  if (slotText() !== '通知') return { ok: false, why: '系統返回收起後第 4 格應變回「通知」，實際「' + slotText() + '」' };
  if (api.narrowFourth.open({ kind: 'setting', cat: 'me' }) !== true || !await until(() => shown(host()) && depth() === 1)) return { ok: false, why: '連按檢查前開內頁沒成功' };
  const hrefBefore = location.href;
  const nfBack = document.querySelector('.nf-host .m-head button[aria-label="返回"]');
  nfBack.click(); nfBack.click(); nfBack.click();
  if (!await until(() => !host() && depth() === 0)) return { ok: false, why: '連按返回箭頭後內頁應收起並退乾淨（內頁位置 ' + !!host() + '，depth ' + depth() + '）' };
  await sleep(500);
  if (location.href !== hrefBefore) return { ok: false, why: '連按返回箭頭不該多退到名單頁以外（' + hrefBefore + ' → ' + location.href + '）' };
  if (host() || shown(backBtn()) || !listShown(list())) return { ok: false, why: '連按返回箭頭後應停在名單欄、不多退一層' };
  if (slotText() !== '通知') return { ok: false, why: '連按收起後第 4 格應變回「通知」，實際「' + slotText() + '」' };
  const chatId = api.ui && api.ui.tabs && api.ui.tabs[0];
  if (!chatId) return { ok: false, why: '情境應有開著的對話分頁可進' };
  if (api.narrowFourth.open({ kind: 'setting', cat: 'me' }) !== true || !await until(() => shown(host()) && depth() === 1)) return { ok: false, why: '第二輪開內頁沒成功' };
  await api.openChat(chatId);
  if (!await until(() => !host() && shown(backBtn()) && !listShown(list()))) return { ok: false, why: '內頁開著時進對話，應退掉內頁並顯示對話欄（內頁位置 ' + !!host() + '，返回鈕 ' + shown(backBtn()) + '）' };
  if (depth() !== 0 || !(history.state && history.state.asnNarrow === 'narrow-chat')) return { ok: false, why: '進對話後記錄上應是對話那一筆、不剩內頁的記錄（state ' + JSON.stringify(history.state) + '）' };
  backBtn().click();
  if (!await until(() => listShown(list()) && !shown(backBtn()))) return { ok: false, why: '進對話後按「‹ 名單」沒有回到名單' };
  if (!await until(() => shown(host()) && depth() === 1)) return { ok: false, why: '從內頁進對話再按「‹ 名單」，應回到剛才的內頁並把記錄推回去（內頁位置 ' + !!host() + '，depth ' + depth() + '）' };
  if (slotText() !== '個人') return { ok: false, why: '回到內頁後第 4 格應寫內頁標題「個人」，實際「' + slotText() + '」' };
  if (onKey() !== 'notice') return { ok: false, why: '回到內頁後應亮第 4 格（內頁在看）' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'narrowFourth',
  kind: '電腦窄版借第 4 格的內頁檢查',
  source: () => narrowFourthProbeSource(),
  scenarios: [
    { name: 'list-narrow-fourth', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true }, ready: '#app.win .m-tabs button[data-tab]', probe: { narrowFourth: true }, shot: 'list-narrow-fourth.png' },
  ],
}
