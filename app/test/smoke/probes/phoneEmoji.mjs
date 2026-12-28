import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const phoneEmojiProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  const shown = sel => [...document.querySelectorAll(sel)].find(e => e.getClientRects().length);
  const wait = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return fn() };
  const button = await wait(() => shown('.m-chat button[aria-label="表情符號"]'));
  if (!button) return { ok: false, why: '找不到表情鈕' };
  button.click();
  const panel = await wait(() => shown('.m-chat .picker'));
  if (!panel) return { ok: false, why: '按了表情鈕，面板沒有打開' };
  await sleep(200);
  const icons = [...panel.querySelectorAll('button')];
  const covered = icons.filter(b => { const r = b.getBoundingClientRect(); return !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) });
  if (!icons.length || covered.length) return { ok: false, why: icons.length + ' 個表情裡有 ' + covered.length + ' 個被切掉或蓋住' };
  const code = icons[0].title, input = shown('.m-chat .composer textarea');
  icons[0].click();
  if (!await wait(() => !shown('.m-chat .picker'), 20)) return { ok: false, why: '選了表情，面板沒有收起來' };
  if (!input.value.includes(code)) return { ok: false, why: '選的表情沒有進輸入框' };
  return { ok: true, why: icons.length + ' 個都點得到' };
  ${CATCH_END_JS}`

export default {
  key: 'phoneEmoji',
  kind: '手機寬度的表情面板檢查',
  source: () => phoneEmojiProbeSource(),
  scenarios: [
    { name: 'list-narrow-emoji', page: 'pages/list/list.html', width: 390, height: 780, state: { signedIn: true, partnerTab: true }, ready: '#app.win .chat-area .compose-main', probe: { phoneEmoji: true } },
  ],
}
