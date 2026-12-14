// 冒煙探測「電腦窄版的返回記錄檢查」（probe.narrowBack，#3181 階段 3a 的 4b）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 真的瀏覽器走一遍：窄視窗重開後停在對話（沒推過記錄）→ 按「‹ 名單」直接回名單、記錄不動 → 從名單點夥伴進對話推一筆 →
// 用瀏覽器真的 history.back()（等同系統返回鍵）回名單 → history.forward() 回對話 → 再按「‹ 名單」退掉那一筆。
// 注意：這裡驗的是瀏覽器的瀏覽記錄與 popstate；Tauri 的 WebView2 上滑鼠側鍵與 Alt+← 有沒有觸發同一條，要在真的視窗上試（預覽站與冒煙環境測不到）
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
  if (pushed()) return { ok: false, why: '重開後記錄上不該已經有推過的那一筆' };
  const base = history.length;
  // 1 重開後就在對話：按返回直接回名單，不碰記錄
  backBtn().click();
  if (!await until(onList)) return { ok: false, why: '按標題列返回鈕沒有回到名單' };
  if (history.length !== base || pushed()) return { ok: false, why: '沒推過那一筆時，按返回不該動記錄（長度 ' + base + ' → ' + history.length + '）' };
  // 2 從名單點夥伴：推一筆
  const buddy = [...document.querySelectorAll('.list-pane .buddy')].find(shown);
  if (!buddy) return { ok: false, why: '名單裡找不到夥伴可以點' };
  buddy.click();
  if (!await until(onChat)) return { ok: false, why: '點夥伴沒有切到對話' };
  if (history.length !== base + 1 || !pushed()) return { ok: false, why: '進對話應推一筆記錄（長度 ' + base + ' → ' + history.length + '，state ' + JSON.stringify(history.state) + '）' };
  // 3 系統返回（瀏覽器真的退一筆）：回名單，記錄回到底層
  history.back();
  if (!await until(onList)) return { ok: false, why: '瀏覽器返回沒有把畫面帶回名單' };
  if (pushed()) return { ok: false, why: '退回之後記錄上不該還是對話那一筆' };
  // 4 系統前進：回對話（有開著的分頁）
  history.forward();
  if (!await until(onChat)) return { ok: false, why: '瀏覽器前進沒有切回對話' };
  if (!pushed()) return { ok: false, why: '前進之後記錄應是對話那一筆' };
  // 5 畫面上標題列的返回鈕：退掉那一筆，等記錄退完才回名單
  backBtn().click();
  if (!await until(onList)) return { ok: false, why: '按標題列返回鈕沒有回到名單' };
  if (!await until(() => !pushed())) return { ok: false, why: '按標題列返回鈕之後記錄上還留著對話那一筆' };
  // 6 退完又進對話：只推一筆、不被晚到的 popstate 切回名單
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
