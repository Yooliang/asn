import { CHATPANE_FN_JS, OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const LONG_ID = 'A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7R8S9T0'
const CODE_LINE = 'x'.repeat(30) + LONG_ID + LONG_ID
const WAKE_INFO = Array.from({ length: 9 }, (_, i) => ({ key: 'P~wake' + i, label: '很長名字的夥伴' + i + '號機', rank: i }))
const at = n => `2026-11-13T01:0${n}:00Z`
export const LONG_WORD_MSGS = [
  { seq: 1, from: 'P~測試機', at: at(0), body: `訂單編號 ${LONG_ID} 已建立。`, relation: 'other', from_kind: 'ai', from_name: '測試機' },
  { seq: 2, from: 'P~測試機', at: at(1), body: `請核對 \`${LONG_ID}\` 這一筆。`, relation: 'other', from_kind: 'ai', from_name: '測試機' },
  { seq: 3, from: 'me', at: at(2), body: `↩ 回覆 測試機：${LONG_ID}${LONG_ID}\n收到，${LONG_ID}`, relation: 'mine' },
  { seq: 4, from: 'P~測試機', at: at(3), body: `**${LONG_ID}**\n\n\`\`\`\n${CODE_LINE}\n\`\`\``, relation: 'other', from_kind: 'ai', from_name: '測試機' },
  { seq: 5, from: 'P~測試機', at: at(4), body: `請依序處理 ${LONG_ID}`, relation: 'other', from_kind: 'ai', from_name: '測試機', wake_info: WAKE_INFO },
]
export const LONG_SENDER = 'nightly-build-' + LONG_ID
export const LONG_SENDER_MSGS = [
  ...LONG_WORD_MSGS,
  { seq: 6, from: 'P~nightly', at: at(5), body: '版本建好了。', relation: 'other', from_kind: 'ai', from_name: LONG_SENDER },
  { seq: 7, from: 'me', at: at(6), body: '收到。', relation: 'mine', reply_to: { seq: 6, from: 'P~nightly', excerpt: '版本建好了。' } },
  { seq: 8, from: 'me', at: at(7), body: '好。', relation: 'mine', reply_to: { seq: 1, from: 'P~測試機', excerpt: '好' } },
]

export const longWordProbeSource = (sender = '') => `(async () => { try {
  const want = ${JSON.stringify(LONG_ID)};
  const sender = ${JSON.stringify(sender)};
  ${SLEEP_JS}
  const vis = e => e && e.getClientRects().length > 0;
  ${CHATPANE_FN_JS}
  const ready = () => { const p = pane(); return !!p && [...p.querySelectorAll('.m-body')].filter(b => b.textContent.includes(want)).length >= 3 };
  for (let i = 0; i < 80 && !ready(); i++) await sleep(100);
  if (!ready()) return { ok: false, why: '群組裡沒有出現帶長編號的訊息' };
  await sleep(300);
  const msgs = [...pane().querySelectorAll('.msgs')].find(vis);
  if (!msgs) return { ok: false, why: '找不到對話區' };
  if (sender && ![...msgs.querySelectorAll('.who-name')].some(e => vis(e) && e.textContent.includes(sender))) return { ok: false, why: '沒有出現名字很長的發言者' };
  if (sender && ![...msgs.querySelectorAll('.quote b')].some(e => vis(e) && e.textContent.includes(sender))) return { ok: false, why: '沒有出現引用名字很長的發言者的回覆' };
  const cut = sender && [...msgs.querySelectorAll('.quote b')].find(e => vis(e) && !e.textContent.includes(sender) && e.scrollWidth > e.clientWidth + 1);
  if (cut) return { ok: false, why: '引用列把短名字「' + cut.textContent.trim() + '」截掉了（內容寬 ' + cut.scrollWidth + '／可見寬 ' + cut.clientWidth + '）' };
  const edge0 = msgs.getBoundingClientRect().left + msgs.clientWidth + 1;
  const name = e => e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).join('.') : '');
  const over = [...msgs.querySelectorAll('*')].filter(e => vis(e) && e.getBoundingClientRect().right > edge0 && !(e.parentElement && e.parentElement !== msgs && e.parentElement.getBoundingClientRect().right > edge0));
  if (msgs.scrollWidth > msgs.clientWidth + 1) return { ok: false, why: '對話區出現橫向捲動：內容寬 ' + msgs.scrollWidth + '／可見寬 ' + msgs.clientWidth + '；最先超出的：' + over.slice(0, 3).map(e => name(e) + '（寬 ' + Math.round(e.getBoundingClientRect().width) + '，上層 ' + name(e.parentElement) + '）').join('、') };
  if (document.documentElement.scrollWidth > innerWidth + 1) return { ok: false, why: '整頁橫向溢出：' + document.documentElement.scrollWidth + '／' + innerWidth };
  const edge = msgs.getBoundingClientRect().right + 1;
  for (const el of msgs.querySelectorAll('.m-body, .quote, .quote b, .who, .l-name, .m-act')) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect().right;
    if (r > edge) return { ok: false, why: '「' + el.textContent.trim().slice(0, 20) + '」超出對話區右緣 ' + Math.round(r - edge) + 'px（' + el.className + '）' };
  }
  const wake = [...msgs.querySelectorAll('.m-act .wake-tags')].find(vis);
  if (wake && wake.scrollWidth <= wake.clientWidth) return { ok: false, why: '叫醒順序列沒有橫向超出，測試資料不夠長' };
  if (wake && getComputedStyle(wake).overflowX !== 'auto') return { ok: false, why: '叫醒順序列不是自己左右捲：' + getComputedStyle(wake).overflowX };
  const row = wake && wake.closest('.m-act');
  if (row && typeof Touch === 'function') {
    row.style.pointerEvents = 'auto';
    const rr = row.getBoundingClientRect();
    const sx = Math.round(innerWidth * 0.8);
    const swipe = async (x0, y) => {
      const hit = row.parentElement.querySelector('.m-body') || msgs;
      const mk = (type, x) => { const t = new Touch({ identifier: 9, target: hit, clientX: x, clientY: y }); const end = type === 'touchend'; return new TouchEvent(type, { bubbles: true, cancelable: true, touches: end ? [] : [t], targetTouches: end ? [] : [t], changedTouches: [t] }) };
      hit.dispatchEvent(mk('touchstart', x0));
      let grabbed = false;
      for (const dx of [20, 40, 80, 120]) { const ev = mk('touchmove', x0 - dx); hit.dispatchEvent(ev); grabbed = grabbed || ev.defaultPrevented; await sleep(20) }
      hit.dispatchEvent(mk('touchend', x0 - 120));
      return grabbed;
    };
    for (const off of [2, 3, 8, Math.round(rr.height / 2), Math.round(rr.height) - 2]) {
      if (off < 0 || off >= rr.height) continue;
      if (await swipe(sx, Math.round(rr.top + off))) return { ok: false, why: '在叫醒順序列上橫滑被滑頁手勢接手了（列上緣往下 ' + off + 'px；應該只捲列本身）' };
    }
  }
  const pre = msgs.querySelector('pre.md-code');
  if (!pre) return { ok: false, why: '程式碼區塊沒有出現' };
  if (getComputedStyle(pre).overflowX !== 'auto') return { ok: false, why: '程式碼區塊不是自己左右捲：' + getComputedStyle(pre).overflowX };
  ${OK_CATCH_END_JS}`

const desk = (skin, suffix) => ({ name: 'list-long-word' + suffix, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, longWord: true, ...(skin ? { skin } : {}) }, ready: '#app.win .actionbar', probe: { longWord: true }, shot: 'list-long-word' + suffix + '.png' })
const narrow = (skin, suffix) => ({ name: 'list-long-word-360' + suffix, page: 'pages/list/list.html', width: 360, height: 640, state: { signedIn: true, groupTab: true, longWord: true, longSender: true, ...(skin ? { skin } : {}) }, ready: '#app.win .chat-area .m-chathead', probe: { longWord: { sender: LONG_SENDER } } })
const phone = (skin, suffix) => ({ name: 'm-long-word-360' + suffix, page: 'pages/m/m.html', width: 360, state: { signedIn: true, mgroup: true, longWord: true, ...(skin ? { skin } : {}) }, ready: '#app.m .m-chat .chatpane', probe: { longWord: true }, shot: 'm-long-word-360' + suffix + '.png' })

export default {
  key: 'longWord',
  kind: '群組長英數字不撐寬對話區',
  source: probe => longWordProbeSource(probe?.longWord?.sender || ''),
  scenarios: [desk('', ''), desk('modern', '-modern'), desk('line', '-line'), narrow('', ''), narrow('modern', '-modern'), narrow('line', '-line'), phone('', ''), phone('modern', '-modern'), phone('line', '-line')],
  table: scenario => { if (!scenario.state.longWord) return undefined; const messages = scenario.state.longSender ? LONG_SENDER_MSGS : LONG_WORD_MSGS; return { relay_room_read: { messages }, android_room_read: { messages } } },
}
