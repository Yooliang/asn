import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { GUIDES } from '../../../ui/lib/settings/guides.mjs'
import { phoneGuideList } from '../../../ui/lib/mobile/mobile-guides.mjs'

const phoneNoted = new Set(phoneGuideList().filter(g => g.note).map(g => g.key))
const NOTED_AT = GUIDES.findIndex(g => phoneNoted.has(g.key))

export const narrowGuideProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const notedAt = ${NOTED_AT};
  const total = ${GUIDES.length};
  const title = ${JSON.stringify(GUIDES[NOTED_AT]?.title ?? '')};
  if (notedAt < 0 || total < 2) return { ok: false, why: '前提不成立：指引要有多篇，且至少一篇在手機版帶附註（篇數 ' + total + '）' };
  const list = () => document.querySelector('.shell > .list-pane');
  const backBtn = () => document.querySelector('.chat-area .pane-back, .chat-area .m-chathead .m-back');
  const until = async (f, n = 60) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const host = () => document.querySelector('.nf-host');
  const depth = () => (history.state && history.state.asnNarrow === 'narrow-page' ? history.state.depth : 0);
  const items = () => [...document.querySelectorAll('.nf-host .m-guide-list .m-row-btn')];
  const article = () => document.querySelector('.nf-host .guide-article');
  const entry = () => document.querySelector('.nf-home .m-guide-entry .m-row-btn');
  if (shown(backBtn())) { backBtn().click(); if (!await until(() => listShown(list()) && !shown(backBtn()))) return { ok: false, why: '「‹ 名單」沒有回到名單' } }
  const settingsTab = document.querySelector('.list-pane .m-tabs button[data-tab="me"]');
  if (!settingsTab) return { ok: false, why: '找不到「設定」大分頁' };
  settingsTab.click();
  if (!await until(() => shown(entry()))) return { ok: false, why: '窄版設定首頁沒有「使用指引」那一列' };
  if (host() || depth() !== 0) return { ok: false, why: '前提不成立：點入口前不該已有內頁（depth ' + depth() + '）' };
  const base = history.length;
  entry().click();
  if (!await until(() => shown(host()) && depth() === 1)) return { ok: false, why: '點「使用指引」應在名單欄第 4 格開內頁（depth ' + depth() + '）' };
  if (!await until(() => items().length === total)) return { ok: false, why: '指引篇目應列出 ' + total + ' 篇，實際 ' + items().length };
  if (document.querySelector('.nf-host .m-guide-badge')) return { ok: false, why: '電腦窄版的篇目不該帶手機版的標籤' };
  items()[notedAt].click();
  if (!await until(() => depth() === 2 && shown(article()))) return { ok: false, why: '點一篇應進單篇並多一層（depth ' + depth() + '）' };
  const head = article().querySelector('h2');
  if (!head || head.textContent.trim() !== title) return { ok: false, why: '單篇標題應是「' + title + '」，實際「' + (head ? head.textContent.trim() : '') + '」' };
  if (items().length) return { ok: false, why: '單篇不該還留著篇目清單' };
  if (document.querySelector('.nf-host .asn-status.k-warn')) return { ok: false, why: '電腦窄版的單篇不該帶手機版的附註' };
  if (history.length !== base + 2) return { ok: false, why: '進篇目與單篇應各推一筆記錄（長度 ' + base + ' → ' + history.length + '）' };
  document.querySelector('.nf-host .m-head button[aria-label="返回"]').click();
  if (!await until(() => depth() === 1 && items().length === total && !article())) return { ok: false, why: '單篇按返回應退回篇目（depth ' + depth() + '）' };
  document.querySelector('.nf-host .m-head button[aria-label="返回"]').click();
  if (!await until(() => !host() && depth() === 0 && shown(entry()))) return { ok: false, why: '篇目按返回應回到設定首頁的入口（內頁位置 ' + !!host() + '，depth ' + depth() + '）' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'narrowGuide',
  kind: '電腦窄版使用指引開在第 4 格',
  source: () => narrowGuideProbeSource(),
  scenarios: [
    { name: 'list-narrow-guide', page: 'pages/list/list.html', width: 360, height: 640, state: { signedIn: true, partnerTab: true }, ready: '#app.win .m-tabs button[data-tab]', probe: { narrowGuide: true }, shot: 'list-narrow-guide.png' },
  ],
}
