import { PID } from '../smoke-codes.mjs'
import { ASK_BOX_JS, CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const LATER = Date.parse('2026-11-14T01:00:00Z')

export const askFollowProbeSource = ({ node }) => `(async () => {
  try {
  ${SLEEP_JS}
  ${ASK_BOX_JS}
  await sleep(900);
  const box = panel.closest('.msgs');
  if (box.querySelectorAll('.msg').length < 150) return { ok: false, why: '對話沒有載入足夠的訊息：' + box.querySelectorAll('.msg').length };
  const unseen = () => {
    const w = panel.querySelector('.m-perm-warn').getBoundingClientRect(), a = box.getBoundingClientRect();
    return w.top >= a.top - 1 && w.bottom <= a.bottom + 1 ? '' : '警告 ' + Math.round(w.top) + '～' + Math.round(w.bottom) + '、訊息區 ' + Math.round(a.top) + '～' + Math.round(a.bottom);
  };
  let serial = 0;
  const arrive = async () => {
    const body = '框開著時新來的第 ' + (++serial) + ' 則';
    globalThis.__smokeOverride = { relay_inbox: { messages: [{ id: '00000000-0000-4000-8000-0000000f010' + serial, from_node: ${JSON.stringify(node)}, from_agent: 'demo', from_partner_id: ${JSON.stringify(PID(node, 'demo'))}, to_agent: '測試機', trust: 'member', body, created_at: new Date(${LATER} + serial * 60000).toISOString() }] } };
    for (const fn of ((globalThis.__smokeListeners || {})['relay-bell'] || [])) fn({ event: 'relay-bell', payload: { kind: 'mail' } });
    for (let i = 0; i < 60 && !box.textContent.includes(body); i++) await sleep(100);
    await sleep(300);
    return box.textContent.includes(body);
  };
  let why = unseen();
  if (why) return { ok: false, why: '停在最底時危險框打開，警告要看得到：' + why };
  if (!await arrive()) return { ok: false, why: '新訊息沒有進到對話裡' };
  why = unseen();
  if (why) return { ok: false, why: '框開著又來新訊息，警告要看得到：' + why };
  box.scrollTop = box.scrollHeight;
  await sleep(300);
  box.scrollTop = box.scrollTop - 30;
  await sleep(300);
  if (!await arrive()) return { ok: false, why: '第二則新訊息沒有進到對話裡' };
  if ([...document.querySelectorAll('.to-latest-btn')].some(e => e.getClientRects().length)) return { ok: false, why: '框看得到時不該出圓鈕' };
  box.scrollTop = box.scrollHeight;
  await sleep(300);
  const options = [...panel.querySelectorAll('.m-term-opt')];
  if (options.length !== 3) return { ok: false, why: '框裡應該有三顆選項鈕，實際 ' + options.length };
  for (const b of options) {
    const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !b.contains(hit)) return { ok: false, why: '選項鈕中心點到的不是自己：' + b.textContent.trim() };
  }
  return { ok: true, why: '' };
  ${CATCH_END_JS}`

export default {
  key: 'askFollow',
  kind: '選項框開著時的捲動檢查',
  source: p => askFollowProbeSource(p.askFollow),
  scenarios: [
    { name: 'm-ask-follow', page: 'pages/m/m.html', state: { signedIn: true, mpermreq: true, permKind: 'danger', followLatest: true }, ready: '#app.m .m-pager .m-search', probe: { askFollow: { node: 'Q' } }, shot: 'm-ask-follow.png' },
  ],
}
