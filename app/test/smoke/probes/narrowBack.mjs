import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const narrowBackProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const list = () => document.querySelector('.shell > .list-pane');
  const backBtn = () => document.querySelector('.chat-area .m-chathead .m-back');
  const onList = () => listShown(list()) && !shown(backBtn());
  const onChat = () => !listShown(list()) && shown(backBtn());
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const pushed = () => !!history.state && history.state.asnNarrow === 'narrow-chat';
  if (!await until(onChat)) return { ok: false, why: '窄視窗一開始應停在對話（有記住的分頁），而且標題列有返回鈕' };
  if (!await until(pushed)) return { ok: false, why: '重開後停在對話，記錄上應補一筆，按返回才不會離開網站' };
  const base = history.length - 1;
  history.back();
  if (!await until(onList)) return { ok: false, why: '重開後按系統返回沒有回到名單' };
  if (pushed()) return { ok: false, why: '重開後退回名單，記錄上不該還是對話那一筆' };
  const buddy = [...document.querySelectorAll('.list-pane .buddy')].find(shown);
  if (!buddy) return { ok: false, why: '名單裡找不到夥伴可以點' };
  buddy.click();
  if (!await until(onChat)) return { ok: false, why: '點夥伴沒有切到對話' };
  if (history.length !== base + 1 || !pushed()) return { ok: false, why: '進對話應推一筆記錄（長度 ' + base + ' → ' + history.length + '，state ' + JSON.stringify(history.state) + '）' };
  history.back();
  if (!await until(onList)) return { ok: false, why: '瀏覽器返回沒有把畫面帶回名單' };
  if (pushed()) return { ok: false, why: '退回之後記錄上不該還是對話那一筆' };
  history.forward();
  if (!await until(onChat)) return { ok: false, why: '瀏覽器前進沒有切回對話' };
  if (!pushed()) return { ok: false, why: '前進之後記錄應是對話那一筆' };
  backBtn().click();
  if (!await until(onList)) return { ok: false, why: '按標題列返回鈕沒有回到名單' };
  if (!await until(() => !pushed())) return { ok: false, why: '按標題列返回鈕之後記錄上還留著對話那一筆' };
  buddy.click();
  if (!await until(onChat)) return { ok: false, why: '再點夥伴沒有切到對話' };
  await sleep(300);
  if (!onChat() || !pushed() || history.length !== base + 1) return { ok: false, why: '再進對話後狀態不對（長度 ' + history.length + '）' };
  ${OK_CATCH_END_JS}`

export default {
  key: 'narrowBack',
  kind: '電腦窄版的返回記錄檢查',
  source: () => narrowBackProbeSource(),
  scenarios: [
    { name: 'list-narrow-back', page: 'pages/list/list.html', width: 500, height: 640, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .m-chathead .m-back', probe: { narrowBack: true }, shot: 'list-narrow-back.png' },
  ],
}
