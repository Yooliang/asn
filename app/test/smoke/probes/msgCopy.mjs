import { OK_CATCH_END_JS, SLEEP_JS, VIS_RECT_JS, chatPaneJs } from '../smoke-probe-js.mjs'

const COMMAND = 'cd app\nnode ci/run-tests.mjs --all'
const REPLY = ['跑這段：', '', '```bash', COMMAND, '```', '', '跑完回報。'].join('\n')

const MSG_COPY_MSGS = [
  { id: '00000000-0000-4000-8000-0000000000c1', dir: 'me', body: '給我指令', created_at: '2026-12-09T01:00:00Z', delivered_at: '2026-12-09T01:00:01Z', acked_at: '2026-12-09T01:00:02Z' },
  { id: '00000000-0000-4000-8000-0000000000c2', dir: 'them', body: REPLY, created_at: '2026-12-09T01:01:00Z' },
  { id: '00000000-0000-4000-8000-0000000000c3', dir: 'them', body: '〔結束通話〕', created_at: '2026-12-09T01:02:00Z' },
]

export const msgCopyProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_RECT_JS}
  ${chatPaneJs()}
  const copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { copied.push(t) } } });
  let msg = null;
  for (let i = 0; i < 60 && !msg; i++) { msg = [...pane.querySelectorAll('.msg')].find(b => vis(b) && b.textContent.includes('跑完回報')) || null; if (!msg) await sleep(100) }
  if (!msg) return { ok: false, why: '找不到有程式碼區塊的那則訊息' };
  const ended = [...pane.querySelectorAll('.msg')].find(b => vis(b) && b.textContent.includes('對方結束了通話'));
  if (!ended) return { ok: false, why: '找不到只有結束通話記號的那則訊息' };
  const rightClick = el => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8 })) };
  const copyItem = () => pane.querySelector('.msg-menu-item[data-key="copy"]');
  if (pane.querySelector('.reply-btn')) return { ok: false, why: '訊息下面不該再有「回覆」「複製」兩個字' };
  rightClick(ended.querySelector('.m-main'));
  await sleep(200);
  if (pane.querySelector('.msg-menu')) return { ok: false, why: '沒有可見文字的訊息不該叫得出選單' };
  const codeBtn = msg.querySelector('.md-pre .md-copy');
  if (!codeBtn || !vis(codeBtn)) return { ok: false, why: '程式碼區塊右上角沒有看得到的複製鈕' };
  const pre = msg.querySelector('.md-pre pre');
  const b = codeBtn.getBoundingClientRect(), p = pre.getBoundingClientRect(), code = pre.querySelector('code').getBoundingClientRect();
  if (!(b.right <= p.right + 1 && b.top >= p.top - 1 && b.bottom <= code.top + 1)) return { ok: false, why: '複製鈕沒有在區塊右上角、或蓋到程式碼' };
  codeBtn.click();
  await sleep(200);
  if (copied[0] !== ${JSON.stringify(COMMAND)}) return { ok: false, why: '程式碼區塊複製到的內容不對：' + JSON.stringify(copied[0]) };
  rightClick(msg.querySelector('.m-body p'));
  await sleep(200);
  const whole = copyItem();
  if (!whole || !vis(whole) || whole.textContent.trim() !== '複製') return { ok: false, why: '對訊息按右鍵沒有看得到的「複製」' };
  whole.click();
  await sleep(200);
  if (copied[1] !== ${JSON.stringify(REPLY)}) return { ok: false, why: '整則複製到的內容不對：' + JSON.stringify(copied[1]) };
  if (!document.body.textContent.includes('已複製')) return { ok: false, why: '複製後沒有「已複製」的提示' };
  const bar = pane.querySelector('.typing');
  if (!bar) return { ok: false, why: '找不到對話底部那一條' };
  bar.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, pointerType: 'mouse' }));
  const para = msg.querySelector('.m-body p');
  const pr = para.getBoundingClientRect();
  rightClick(para);
  await sleep(200);
  const menu = pane.querySelector('.msg-menu');
  const mr = menu?.getBoundingClientRect();
  if (!mr || mr.left < 0 || mr.top < 0 || mr.right > innerWidth + 1 || mr.bottom > innerHeight + 1) return { ok: false, why: '右鍵選單沒有整個在視窗裡' };
  const nearX = Math.min(Math.abs(mr.left - pr.left - 8), Math.abs(mr.right - pr.left - 8)), nearY = Math.min(Math.abs(mr.top - pr.top - 8), Math.abs(mr.bottom - pr.top - 8));
  if (nearX > 2 || nearY > 2) return { ok: false, why: '右鍵選單沒有開在游標旁：差 ' + Math.round(nearX) + ',' + Math.round(nearY) };
  ${OK_CATCH_END_JS}`

export default {
  key: 'msgCopy',
  kind: '複製訊息與程式碼區塊檢查',
  source: () => msgCopyProbeSource(),
  scenarios: [
    { name: 'list-msg-copy', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, partnerTab: true, msgCopy: true }, ready: '#app.win .actionbar', probe: { msgCopy: true }, shot: 'list-msg-copy.png' },
  ],
  table: scenario => (scenario.state?.msgCopy ? { relay_chat_history: { messages: MSG_COPY_MSGS } } : undefined),
}
