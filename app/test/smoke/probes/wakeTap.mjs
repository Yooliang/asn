import { AT_JS, CATCH_END_JS, CHATPANE_FN_JS, SLEEP_JS, pollJs, realJs } from '../smoke-probe-js.mjs'

const WAKE_INFO = [{ key: 'P~甲', label: '家用正見', rank: 0 }, { key: 'P~乙', label: 'VM管理', rank: 1 }]
const at = n => `2026-11-13T01:0${n}:00Z`
export const WAKE_TAP_FIRST = '大家幫看一下這份報告。'
export const WAKE_TAP_MSGS = [
  { seq: 1, from: 'me', at: at(0), body: WAKE_TAP_FIRST, relation: 'mine', wake_info: WAKE_INFO },
  { seq: 2, from: 'P~測試機', at: at(1), body: '好，我先看第一段。', relation: 'other', from_kind: 'ai', from_name: '測試機' },
  { seq: 3, from: 'me', at: at(2), body: '再麻煩一則。', relation: 'mine', wake_info: WAKE_INFO },
]

export const wakeTapProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${AT_JS}
  ${realJs(400)}
  ${pollJs('waitFor', 80)}
  const vis = e => !!e && e.getClientRects().length > 0;
  ${CHATPANE_FN_JS}
  if (!matchMedia('(hover: none)').matches) return { ok: false, why: '這一頁不是觸控模式（hover: none 不成立），量不到手機的規則' };
  const msgOf = text => [...(pane()?.querySelectorAll('.msgs .msg') || [])].find(m => vis(m) && (m.querySelector('.m-body')?.textContent || '').includes(text));
  const first = await waitFor(() => msgOf(${JSON.stringify(WAKE_TAP_FIRST)}));
  if (!first) return { ok: false, why: '群組裡沒有出現帶叫醒順序的訊息' };
  await sleep(300);
  const row = first.querySelector('.m-act');
  if (!row) return { ok: false, why: '有叫醒對象的訊息底下沒有叫醒順序那一行' };
  const all = [...first.closest('.msgs').querySelectorAll('.msg')];
  const next = all[all.indexOf(first) + 1];
  if (!next) return { ok: false, why: '找不到下面那則訊息' };
  if (getComputedStyle(row).visibility === 'visible' && first.classList.contains('act-on')) return { ok: false, why: '還沒點，叫醒順序那一行就已經打開' };
  const top = e => e.getBoundingClientRect().top;
  const before = { first: top(first), next: top(next) };
  const body = first.querySelector('.m-body');
  await real({ hold: [...at(body), 40] });
  const on = await waitFor(() => first.classList.contains('act-on') && getComputedStyle(row).visibility === 'visible' ? true : null, 20);
  if (!on) return { ok: false, why: '手指點訊息沒有打開叫醒順序那一行（act-on ' + first.classList.contains('act-on') + '、visibility ' + getComputedStyle(row).visibility + '）' };
  await sleep(200);
  const after = { first: top(first), next: top(next) };
  const moved = Math.abs(after.next - before.next), shifted = Math.abs(after.first - before.first);
  if (moved > 0.5 || shifted > 0.5) return { ok: false, why: '點訊息打開叫醒順序後對話串被推動：下面那則 ' + before.next.toFixed(1) + '→' + after.next.toFixed(1) + '、點的那則 ' + before.first.toFixed(1) + '→' + after.first.toFixed(1) };
  return { ok: true, why: '點開前後下面那則都在 ' + after.next.toFixed(1) + '、叫醒那一行高 ' + row.getBoundingClientRect().height };
  ${CATCH_END_JS}`

const scenario = (skin, suffix) => ({ name: 'list-wake-tap-360' + suffix, page: 'pages/list/list.html', width: 360, height: 640, state: { signedIn: true, groupTab: true, wakeTap: true, ...(skin ? { skin } : {}) }, ready: '#app.win .chat-area .m-chathead', probe: { wakeTap: true } })

export default {
  key: 'wakeTap',
  kind: '手機點群組訊息不推動對話串',
  source: () => wakeTapProbeSource(),
  scenarios: [scenario('', ''), scenario('modern', '-modern'), scenario('line', '-line')],
  table: sc => (sc.state.wakeTap ? { relay_room_read: { messages: WAKE_TAP_MSGS }, android_room_read: { messages: WAKE_TAP_MSGS } } : undefined),
}
