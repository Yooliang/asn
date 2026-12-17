import { LTERM_PARTNERS } from '../smoke-desk-term.mjs'
import { OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS, VIS_SEL_JS, pollJs } from '../smoke-probe-js.mjs'
import { INPUT_MIN_W } from '../../../ui/lib/roster/merge.mjs'

const VIEW = 11
const SLACK_PX = 4

const paneSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const pane = () => document.querySelector('.chat-area');
  const all = s => [...pane().querySelectorAll(s)].filter(shown);
  const inside = e => e.getBoundingClientRect().right <= pane().getBoundingClientRect().right + ${SLACK_PX};
  const open = async title => {
    const row = [...document.querySelectorAll('.cat-list .guide-item')].find(e => e.textContent.includes(title));
    if (!row) return false;
    row.click();
    return true;
  };
  const input = () => all('.compose-main textarea')[0];
  if (!await until(() => input())) return { ok: false, why: '左右並排時右欄沒有輸入框' };
  input().value = '好';
  input().dispatchEvent(new Event('input', { bubbles: true }));
  if (!await until(() => all('.compose-main .composer .composer-send, .compose-main .composer .aero-btn').length > 0)) return { ok: false, why: '打了字之後沒有傳送鈕' };
  if (input().getBoundingClientRect().width < ${INPUT_MIN_W - SLACK_PX}) return { ok: false, why: '輸入框被擠到只剩 ' + Math.round(input().getBoundingClientRect().width) + 'px' };
  if (!inside(all('.compose-main .composer .composer-send, .compose-main .composer .aero-btn')[0])) return { ok: false, why: '傳送鈕超出右欄' };
  const tab = document.querySelector('.top-tabs .ttab-settings');
  if (!tab) return { ok: false, why: '找不到「設定」分頁' };
  tab.click();
  if (!await until(() => document.querySelector('.cat-list .guide-item'))) return { ok: false, why: '左右並排時「設定」分頁沒有分類清單' };
  if (!await open('進階設定') || !await until(() => all('.dv-row').length > 0)) return { ok: false, why: '「進階設定」沒有開出各家清單' };
  for (const row of all('.dv-row')) {
    const sub = row.querySelector('.dv-sub');
    const em = parseFloat(getComputedStyle(sub).fontSize);
    if (sub.getBoundingClientRect().width < em * 5 - ${SLACK_PX}) return { ok: false, why: '說明文字被擠成窄條：' + sub.textContent.trim() + '（寬 ' + Math.round(sub.getBoundingClientRect().width) + 'px）' };
    if (!inside(row.querySelector(':scope > .asn-btn'))) return { ok: false, why: '「詳情」超出右欄' };
  }
  if (!await open('個人') || !await until(() => all('.av-set .av-btns .asn-btn').length > 0)) return { ok: false, why: '「個人」沒有開出大頭貼按鈕' };
  const cut = all('.av-set .av-btns .asn-btn').find(b => !inside(b));
  if (cut) return { ok: false, why: '大頭貼按鈕超出右欄：' + cut.textContent.trim() };
  const label = all('.av-set .avs-tx b')[0];
  const box = label && label.parentElement.getBoundingClientRect();
  if (!label || label.getBoundingClientRect().right > box.right + ${SLACK_PX}) return { ok: false, why: '「頭像風格」那一列的字被按鈕蓋掉' };
  ${OK_CATCH_END_JS}`

const termSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${pollJs('wait', 60)}
  ${VIS_SEL_JS}
  const more = await wait(() => vis('.mbar-more .mbtn')[0]);
  if (!more) return { ok: false, why: '聊天標頭沒有「…」' };
  more.click();
  const entry = await wait(() => vis('button').find(b => b.getAttribute('aria-disabled') !== 'true' && (b.getAttribute('aria-label') || b.textContent || '').includes('終端')));
  if (!entry) return { ok: false, why: '「…」裡沒有「終端」' };
  entry.click();
  if (!await wait(() => document.querySelector('.chatpane-main .term-view-screen'))) return { ok: false, why: '終端開不起來' };
  const row = document.querySelector('.chatpane-main:has(.term-view-screen) .compose-row');
  if (!row) return { ok: false, why: '終端畫面下面沒有輸入列' };
  const style = getComputedStyle(row);
  const gap = style.getPropertyValue('--chat-gap').trim();
  if (!gap || style.paddingLeft !== gap || style.paddingRight !== gap) return { ok: false, why: '終端畫面的輸入列和上方畫面沒有對齊：左右內距 ' + style.paddingLeft + '／' + style.paddingRight + '，應為 ' + gap };
  ${OK_CATCH_END_JS}`

const scene = skin => ({ name: `list-merged-pane-780-${skin}`, page: 'pages/list/list.html', width: 780, height: 640, state: { signedIn: true, partnerTab: true, skin }, ready: '#app.win .top-tabs .ttab', probe: { mergedNarrowPane: 'narrow' }, shot: `list-merged-pane-780-${skin}.png` })
const termScene = { name: 'list-merged-pane-term-modern', page: 'pages/list/list.html', state: { signedIn: true, dtermLocal: true, skin: 'modern' }, ready: '#app.win .chatpane .actionbar', probe: { mergedNarrowPane: 'term' }, shot: 'list-merged-pane-term-modern.png' }

export default {
  key: 'mergedNarrowPane',
  kind: '整合視窗右欄版面檢查',
  source: probe => (probe.mergedNarrowPane === 'term' ? termSource() : paneSource()),
  table: s => (s.probe?.mergedNarrowPane === 'term' ? {
    __tvLive: undefined,
    term_view_open: { by: 'partnerId', values: { [LTERM_PARTNERS.demo]: VIEW }, fallback: VIEW },
    term_view_history: { text: '', meta: { cursor_x: 0, cursor_y: 0, cols: 80, rows: 24 } },
    term_view_input: null,
  } : undefined),
  scenarios: [...['aero', 'modern', 'line'].map(scene), termScene],
}
