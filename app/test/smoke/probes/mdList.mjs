// 冒煙探測「訊息裡用空行隔開的編號清單」（probe.mdList，#3209）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 電腦與手機共用同一支 Markdown 解析：那則訊息只能有一個 <ol>、三個 <li>，畫面上看到的序號是 1、2、3（以前三個都是「1.」）
import { OK_CATCH_END_JS, SLEEP_JS, VIS_RECT_JS, chatPaneJs } from '../smoke-probe-js.mjs'

// AI 最常這樣寫編號清單——每項之間空一行；要一個清單、序號 1 2 3
const MD_LIST_MSGS = [
  { id: '00000000-0000-4000-8000-0000000000f1', dir: 'me', body: '今天有哪幾件事要處理？', created_at: '2026-12-09T01:00:00Z', delivered_at: '2026-12-09T01:00:01Z', acked_at: '2026-12-09T01:00:02Z' },
  { id: '00000000-0000-4000-8000-0000000000f2', dir: 'them', body: ['有三件：', '', '1. 修好登入頁的按鈕', '', '2. 補上安裝說明', '', '3. 回覆擁有者的截圖'].join('\n'), created_at: '2026-12-09T01:01:00Z' },
]

export const mdListProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_RECT_JS}
  ${chatPaneJs()}
  let body = null;
  for (let i = 0; i < 60 && !body; i++) { body = [...pane.querySelectorAll('.msg .m-body')].find(b => vis(b) && b.textContent.includes('回覆擁有者的截圖')) || null; if (!body) await sleep(100) }
  if (!body) return { ok: false, why: '找不到有編號清單的那則訊息' };
  const lists = body.querySelectorAll('ol');
  if (lists.length !== 1) return { ok: false, why: '編號清單被拆成 ' + lists.length + ' 個（每個都會從 1 開始）' };
  const items = [...lists[0].children].filter(li => li.tagName === 'LI');
  if (items.length !== 3) return { ok: false, why: '清單裡有 ' + items.length + ' 項，應該是 3 項' };
  // 畫面上的序號是瀏覽器替 <ol> 數的；每一項都要看得到（有高度、是清單樣式）、由上往下排
  if (items.some(li => !(li.getBoundingClientRect().height > 0 && getComputedStyle(li).display === 'list-item'))) return { ok: false, why: '有清單項看不到或不是清單樣式' };
  const tops = items.map(li => li.getBoundingClientRect().top);
  if (!(tops[0] < tops[1] && tops[1] < tops[2])) return { ok: false, why: '三項沒有由上往下排：' + tops.map(Math.round).join(',') };
  ${OK_CATCH_END_JS}`

export default {
  key: 'mdList',
  kind: '編號清單（空行隔開）檢查',
  source: () => mdListProbeSource(),
  // 手機（m.html）與電腦（list.html）各一個情境，含截圖（#3209）
  scenarios: [
    { name: 'm-md-list', page: 'pages/m/m.html', state: { signedIn: true, mbar: 'offline', mdList: true }, ready: '#app.m .m-chat .chatpane', probe: { mdList: true }, shot: 'm-md-list.png' },
    { name: 'list-md-list', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, mdList: true }, ready: '#app.win .actionbar', probe: { mdList: true }, shot: 'list-md-list.png' },
  ],
  // 假後台：對話裡放那則有編號清單的信
  table: scenario => (scenario.state?.mdList ? { relay_chat_history: { messages: MD_LIST_MSGS } } : undefined),
}
