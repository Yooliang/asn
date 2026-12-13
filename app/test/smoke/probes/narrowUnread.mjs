import { PID } from '../smoke-codes.mjs'
import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const narrowUnreadProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const list = () => document.querySelector('.shell > .list-pane');
  const backBtn = () => document.querySelector('.chat-area .m-chathead .m-back');
  const onList = () => listShown(list()) && !shown(backBtn());
  const onChat = () => !listShown(list()) && shown(backBtn());
  const until = async (f, n = 60) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const buddy = () => [...document.querySelectorAll('.list-pane .buddy')].find(shown);
  const badges = () => [...document.querySelectorAll('.list-pane .buddy .unread')].filter(shown).map(e => e.textContent.trim());
  const oneUnread = () => badges().length > 0 && badges().every(t => t === '1');
  const ring = () =>{ for (const fn of ((globalThis.__smokeListeners || {})['relay-bell'] || [])) fn({ event: 'relay-bell', payload: null }) };
  let seq = 0;
  const deliver = () => {
    seq++;
    const mail = { id: '00000000-0000-4000-8000-00000000c90' + seq, from_node: 'P', from_agent: 'demo', from_partner_id: '${PID('P', 'demo')}', body:'停在名單時收到的第 ' + seq + ' 則', trust: 'member', to_agent: '測試機', created_at: new Date().toISOString() };
    globalThis.__smokeOverride = { relay_inbox: { messages: [mail] }, relay_ack: null, relay_read_sync: { marks: [] }, show_toast: null };
    ring();
  };
  const toList = async () => { backBtn().click(); return until(() => onList() && history.state?.asnNarrow !== 'narrow-chat') };
  if (!await until(onChat)) return { ok: false, why: '窄視窗一開始應停在對話' };
  if (!await toList()) return { ok: false, why: '按標題列返回鈕沒有回到名單' };
  deliver();
  if (!await until(oneUnread)) return { ok: false, why: '停在名單時收到的信沒有算未讀（名單上的未讀數字：' + JSON.stringify(badges()) + '）' };
  buddy().click();
  if (!await until(onChat)) return { ok: false, why: '點夥伴沒有切到對話' };
  if (!await toList()) return { ok: false, why: '看完之後回不到名單' };
  if (badges().length) return { ok: false, why: '點夥伴看過之後未讀沒有消掉：' + JSON.stringify(badges()) };
  deliver();
  if (!await until(oneUnread)) return { ok: false, why: '第二次停在名單時收到的信沒有算未讀：' + JSON.stringify(badges()) };
  history.forward();
  if (!await until(onChat)) return { ok: false, why: '瀏覽器前進沒有切回對話' };
  await sleep(200);
  if (!await toList()) return { ok: false, why: '前進回對話後回不到名單' };
  if (badges().length) return { ok: false, why: '用系統前進回到對話，看過之後未讀沒有消掉：' + JSON.stringify(badges()) };
  deliver();
  if (!await until(oneUnread)) return { ok: false, why: '第三次停在名單時收到的信沒有算未讀：' + JSON.stringify(badges()) };
  const hasFocus = document.hasFocus;
  document.hasFocus = () => false;
  history.forward();
  const back = await until(onChat) && (await sleep(200), await toList());
  document.hasFocus = hasFocus;
  if (!back) return { ok: false, why: '沒有焦點時前進回對話後回不到名單' };
  if (!oneUnread()) return { ok: false, why: '人沒在看這扇窗卻被標成已讀：' + JSON.stringify(badges()) };
  document.hasFocus = () => false;
  history.forward();
  if (!await until(onChat)) return { ok: false, why: '第四次前進沒有回到對話' };
  await sleep(200);
  document.hasFocus = hasFocus;
  window.dispatchEvent(new Event('focus'));
  await sleep(200);
  if (!await toList()) return { ok: false, why: '拿回焦點後回不到名單' };
  if (badges().length) return { ok: false, why: '人回到這扇窗、對話開在眼前，未讀卻沒有消掉：' + JSON.stringify(badges()) };
  ${OK_CATCH_END_JS}`

export default {
  key: 'narrowUnread',
  kind: '電腦窄版停在名單時的未讀檢查',
  source: () => narrowUnreadProbeSource(),
  table: scenario => (scenario.state.narrowUnread ? { show_toast: null, relay_ack: null, relay_read_sync: { marks: [] } } : undefined),
  scenarios: [
    { name: 'list-narrow-unread', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true, narrowUnread: true }, ready: '#app.win .chat-area .m-chathead .m-back', probe: { narrowUnread: true } },
  ],
}
