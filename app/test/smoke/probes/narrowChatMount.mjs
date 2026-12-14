import { OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const narrowChatMountProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const q = s => document.querySelector(s);
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const css = () => q('#narrow-phone-css');
  const anyShown = sel => [...document.querySelectorAll(sel)].find(shown);
  const head = '.chat-area .m-chathead ';
  const opener = () => anyShown(head + '.m-head-more, ' + head + '.m-plate');
  const present = [
    ['.chat-area .m-chathead', '手機式的對話標題列'], [head + '.m-back', '返回箭頭'], [head + '.m-title, ' + head + '.m-plate-name', '名字'],
    [head + '.m-head-more, ' + head + '.m-plate', '打開選單的入口（⋯ 或名牌）'],
    ['.chat-area .composer textarea', '輸入框'],
    ...(document.documentElement.dataset.skin === 'line' ? [] : [[head + '.m-pic, ' + head + '.m-plate-pic', '大頭貼']]),
  ];
  const absent = [
    ['.chat-area .tabbar', '分頁列'], ['.chat-area .ctab', '分頁'], ['.chat-area .pane-back', '「‹ 名單」返回列'], ['.chat-area .actionbar', '功能列'],
    ['.chat-area .toolbar .tool.mic', '麥克風'], ['.chat-area .toolbar .tool.call', '通話鈕'], ['.chat-area .usage-acct', '電腦版用量列的帳號格'],
  ];
  if (!await until(() => shown(q('.chat-area .m-chathead')))) return { ok: false, why: '窄版對話頁沒有手機式的標題列' };
  document.activeElement?.blur();
  for (const [sel, name] of present) if (!await until(() => anyShown(sel))) return { ok: false, why: '應該有' + name + '（' + sel + '）' };
  for (const [sel, name] of absent) if (anyShown(sel)) return { ok: false, why: '不該出現' + name + '（' + sel + '）' };
  if (!q('.chat-area .toolbar .tool.cam')) return { ok: false, why: '輸入列沒有相機（收合狀態也要在）' };
  const usageStrip = () => anyShown('.chat-area .typing.usage-strip');
  if (!await until(() => !!usageStrip())) return { ok: false, why: '窄版對話底部用量列不見了（三套外觀都要在，預設開）' };
  const ur = usageStrip().getBoundingClientRect();
  if (ur.bottom > innerHeight + 1 || ur.top < 0) return { ok: false, why: '窄版對話底部用量列被擠出畫面：@' + Math.round(ur.top) + ' 高 ' + Math.round(ur.height) + '，視窗高 ' + innerHeight };
  if (!css() || css().media !== 'all') return { ok: false, why: '顯示窄版對話頁時，手機樣式表應該啟用（media=' + (css() && css().media) + '）' };
  if (!q('.chat-area').classList.contains('m-body')) return { ok: false, why: '對話區沒有掛手機的字級與鈕高範圍（m-body）' };
  const lineLook = document.documentElement.dataset.skin === 'line';
  if (lineLook && anyShown('.list-pane .m-tabs button[data-tab]')) return { ok: false, why: 'LINE 外觀的窄版對話頁照手機要收起四個大分頁' };
  if (!lineLook && !anyShown('.list-pane .m-tabs button[data-tab]')) return { ok: false, why: '四個大分頁不見了（只有 LINE 外觀照手機收起）' };
  if (q('.shell.narrow-frame')?.querySelector('.titlebar, .t-btns, .tb')) return { ok: false, why: '手機框裡面還放著視窗鈕，視窗鈕要由外層包' };
  const winBtns = [...document.querySelectorAll('.win > .titlebar .tb')].filter(shown);
  if (!winBtns.length) return { ok: false, why: '量不到外層視窗鈕，頁頭按鈕有沒有被疊住沒量到' };
  for (const btn of [...document.querySelectorAll(head + 'button')].filter(shown)) {
    const r = btn.getBoundingClientRect();
    for (const wb of winBtns) {
      const w = wb.getBoundingClientRect();
      if (r.left < w.right && w.left < r.right && r.top < w.bottom && w.top < r.bottom) return { ok: false, why: '對話頁頭按鈕（' + (btn.getAttribute('aria-label') || btn.className) + '）被視窗鈕（' + (wb.getAttribute('aria-label') || wb.className) + '）疊住：頁頭鈕 @' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + '，視窗鈕 @' + Math.round(w.left) + ',' + Math.round(w.top) + ' ' + Math.round(w.width) + 'x' + Math.round(w.height) };
    }
  }
  for (const [sel, size] of [['.reply-btn', '12px'], ['.spk', '16px']]) {
    const btn = q('.chat-stack.m-chat ' + sel);
    if (!btn) return { ok: false, why: '沒有可量字級的按鈕（' + sel + '）' };
    if (getComputedStyle(btn).fontSize !== size) return { ok: false, why: sel + ' 的字級要和手機一樣是 ' + size + '，實際 ' + getComputedStyle(btn).fontSize };
  }
  for (const btn of [...document.querySelectorAll('.chat-stack.m-chat .msg .reply-btn')].filter(b => b.getClientRects().length)) {
    const r = btn.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(btn).paddingLeft) + parseFloat(getComputedStyle(btn).paddingRight);
    const ruler = document.createElement('span');
    ruler.textContent = btn.textContent.trim();
    ruler.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:16px';
    ruler.style.fontFamily = getComputedStyle(btn).fontFamily;
    btn.parentNode.appendChild(ruler);
    const want = Math.round(ruler.getBoundingClientRect().width + pad);
    ruler.remove();
    if (r.width + 0.5 < want || r.height + 0.5 < 24) return { ok: false, why: '「' + btn.textContent.trim() + '」字變小後可按範圍也縮了：' + Math.round(r.width) + 'x' + Math.round(r.height) + '，要至少 ' + want + 'x24' };
  }
  opener().click();
  if (!await until(() => shown(q('.m-ops .m-ops-panel')))) return { ok: false, why: '按「⋯」或名牌沒有升起選單' };
  if (!q('.m-ops .m-ops-panel').hasAttribute('data-toast-anchor')) return { ok: false, why: '選單沒有掛 sheet 錨點' };
  if (!q('.m-ops .m-ops-cancel')) return { ok: false, why: '選單沒有「取消」' };
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  if (!await until(() => !q('.m-ops'))) return { ok: false, why: '按 Esc 沒有收起選單' };
  opener().click();
  if (!await until(() => shown(q('.m-ops .m-ops-panel')))) return { ok: false, why: '第二次按「⋯」或名牌沒有升起選單' };
  q('.m-ops .m-ops-cancel').click();
  if (!await until(() => !q('.m-ops'))) return { ok: false, why: '按「取消」沒有收起選單' };
  q('.chat-area .m-chathead .m-back').click();
  if (!await until(() => !shown(q('.chat-area')))) return { ok: false, why: '按返回箭頭沒有回到名單' };
  if (css().media !== 'all') return { ok: false, why: '回到窄版名單後手機樣式表應該繼續啟用（media=' + css().media + '）' };
  try {
    q('.list-pane .m-tabs button[data-tab="me"]').click();
    const look = () => [...document.querySelectorAll('.nf-home .m-set-list .m-row-btn')].find(b => shown(b) && b.getBoundingClientRect().left >= -1 && b.getBoundingClientRect().right <= window.innerWidth + 1 && b.querySelector('b').textContent.trim() === '外觀');
    if (!await until(look)) return { ok: false, why: '設定分頁沒有「外觀」' };
    look().click();
    if (!await until(() => shown(q('.nf-host .asn-look-usage [role=switch]')))) return { ok: false, why: '窄版的外觀頁沒有用量列開關' };
    if (q('.nf-host .asn-look-usage [role=switch]').getAttribute('aria-checked') !== 'true') return { ok: false, why: '用量列開關預設要是開的' };
    q('.nf-host .asn-look-usage [role=switch]').click();
    q('.nf-host .m-head button[aria-label="返回"]').click();
    if (!await until(() => !q('.nf-host') && shown(q('.list-pane .m-tabs button[data-tab="list"]')))) return { ok: false, why: '從外觀頁回不到名單' };
    q('.list-pane .m-tabs button[data-tab="list"]').click();
    const buddy = () => anyShown('.list-pane .buddy:not(.term-buddy):not(.guide-item)');
    if (!await until(buddy)) return { ok: false, why: '名單上找不到剛才的夥伴' };
    buddy().click();
    if (!await until(() => opener())) return { ok: false, why: '從名單回不到窄版對話頁' };
    if (anyShown('.chat-area .usage-strip')) return { ok: false, why: '關掉用量列後對話頁還看得到用量列' };
    opener().click();
    if (!await until(() => shown(q('.m-ops .usage-menu-item')))) return { ok: false, why: '關掉用量列後「⋯」沒有「用量」' };
    q('.m-ops .usage-menu-item').click();
    if (!await until(() => shown(q('.m-ops .usage-panel')))) return { ok: false, why: '點「用量」沒有升起用量抽屜' };
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    if (!await until(() => !q('.m-ops'))) return { ok: false, why: '按 Esc 沒有收起用量抽屜' };
    q('.chat-area .m-chathead .m-back').click();
    if (!await until(() => shown(q('.list-pane .m-tabs button[data-tab="me"]')))) return { ok: false, why: '用量抽屜收起後回不到名單' };
    q('.list-pane .m-tabs button[data-tab="me"]').click();
    if (!await until(look)) return { ok: false, why: '設定分頁沒有「外觀」（開回用量列）' };
    look().click();
    if (!await until(() => shown(q('.nf-host .asn-look-usage [role=switch]')))) return { ok: false, why: '窄版的外觀頁沒有用量列開關（開回用量列）' };
    if (q('.nf-host .asn-look-usage [role=switch]').getAttribute('aria-checked') === 'true') return { ok: false, why: '用量列開關應該還關著' };
    q('.nf-host .asn-look-usage [role=switch]').click();
    q('.nf-host .m-head button[aria-label="返回"]').click();
    if (!await until(() => !q('.nf-host') && shown(q('.list-pane .m-tabs button[data-tab="list"]')))) return { ok: false, why: '開回用量列後從外觀頁回不到名單' };
    q('.list-pane .m-tabs button[data-tab="list"]').click();
    if (!await until(buddy)) return { ok: false, why: '名單上找不到剛才的夥伴（開回用量列）' };
    buddy().click();
    if (!await until(() => opener())) return { ok: false, why: '開回用量列後從名單回不到窄版對話頁' };
    if (!await until(() => !!usageStrip())) return { ok: false, why: '開回用量列後對話底部用量列沒有回來' };
  } finally { localStorage.removeItem('asnUsageBar') }
  ${OK_CATCH_END_JS}`

const SKINS = [['aero', {}], ['modern', { skin: 'modern' }], ['line', { skin: 'line', lineMsgs: true }]]
const WIDTHS = [390, 500]

export default {
  key: 'narrowChatMount',
  kind: '電腦窄版對話頁掛手機元件的結構檢查',
  source: () => narrowChatMountProbeSource(),
  scenarios: WIDTHS.flatMap(width => SKINS.map(([skin, extra]) => ({
    name: `list-narrow-chat-mount-${width}-${skin}`, page: 'pages/list/list.html', width, height: 780,
    state: { signedIn: true, partnerTab: true, chatMsgs: !extra.lineMsgs, ...extra },
    ready: '#app.win .chat-area .m-chathead', probe: { narrowChatMount: true }, shot: `list-narrow-chat-mount-${width}-${skin}.png`,
  }))),
}
