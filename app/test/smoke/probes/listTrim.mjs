import { AT_JS, CHATS_NO_GROUP_ACTIONS_GUARD_JS, CHAT_LIST_EL_JS, OK_CATCH_END_JS, R_JS, SLEEP_JS, VIS_STRICT_JS, pollJs, realFixedJs } from '../smoke-probe-js.mjs'

export const listTrimProbeSource = probe => `(async () => {
  try {
  const line = ${JSON.stringify(probe.listTrim === 'line')};
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${AT_JS}
  ${realFixedJs(350)}
  ${pollJs('waitFor', 50)}
  ${R_JS}
  const tab = l => [...document.querySelectorAll('.top-tabs .ttab')].find(e => (e.querySelector('span') && e.querySelector('span').textContent.trim() === l) || (e.getAttribute('aria-label') || '').startsWith(l));
  await sleep(300);
  const input = document.querySelector('.content .search-box input[aria-label="搜尋聯絡人"]');
  if (!vis(input)) return { ok: false, why: '夥伴分頁找不到搜尋框' };
  if ([...document.querySelectorAll('.content .search > .search-ic')].some(vis)) return { ok: false, why: '搜尋框右邊還有一顆獨立的放大鏡' };
  const mag = document.querySelector('.content .search-box .search-in');
  if (line) {
    if (vis(mag)) return { ok: false, why: 'LINE 外觀不該另外放放大鏡鈕（框內左側是底圖）' };
  } else {
    if (!vis(mag)) return { ok: false, why: '搜尋框裡沒有放大鏡' };
    const a = R(input), b = R(mag);
    if (b.left < a.left || b.right > a.right || b.top < a.top || b.bottom > a.bottom) return { ok: false, why: '放大鏡不在搜尋框裡：框 ' + [a.left, a.top, a.right, a.bottom].map(Math.round) + '，放大鏡 ' + [b.left, b.top, b.right, b.bottom].map(Math.round) };
    if (a.right - b.right > 8) return { ok: false, why: '放大鏡沒有靠框的右側：差 ' + Math.round(a.right - b.right) + 'px' };
    input.blur(); await sleep(100);
    if (document.activeElement === input) return { ok: false, why: '測試前搜尋框不該有游標' };
    await real({ click: at(mag) });
    if (document.activeElement !== input) return { ok: false, why: '點框內的放大鏡，游標沒有進搜尋框（現在在 ' + (document.activeElement && (document.activeElement.className || document.activeElement.tagName)) + '）' };
    await real({ text: 'zz' });
    if (input.value !== 'zz') return { ok: false, why: '點放大鏡後打字沒有進搜尋框：' + JSON.stringify(input.value) };
    input.value = ''; input.dispatchEvent(new Event('input'));
  }
  await real({ click: at(tab('對話')) });
  await waitFor(() => vis(document.querySelector('.chat-list')));
  ${CHAT_LIST_EL_JS}
  if (!vis(chats)) return { ok: false, why: '對話分頁沒有顯示' };
  ${CHATS_NO_GROUP_ACTIONS_GUARD_JS}
  for (const [item, want] of [['建立群組…', '建立'], ['加入群組…', '加入']]) {
    const plus = [...document.querySelectorAll('.chat-list .search-plus, .me .plus-btn')].find(vis);
    if (!plus) return { ok: false, why: '找不到「＋」' };
    await real({ click: at(plus) });
    const menu = document.querySelector('.launch-picker');
    if (!vis(menu)) return { ok: false, why: '點「＋」沒有打開選單' };
    const btn = [...menu.querySelectorAll('button')].find(b => b.textContent.trim() === item);
    if (!vis(btn)) return { ok: false, why: '「＋」選單裡沒有「' + item + '」' };
    const hit = document.elementFromPoint(...at(btn));
    if (hit !== btn && !btn.contains(hit)) return { ok: false, why: '「' + item + '」被別的東西蓋住：' + (hit && (hit.className || hit.tagName)) + ' @' + at(btn) };
    await real({ click: at(btn) });
    for (let i = 0; i < 20 && !vis(document.querySelector('.gs-panel')); i++) await sleep(100);
    const panel = document.querySelector('.gs-panel');
    const title = panel && panel.querySelector('.dlg-head h3') ? panel.querySelector('.dlg-head h3').textContent.trim() : '';
    if (!vis(panel) || !title.includes(want)) return { ok: false, why: '點「' + item + '」沒有打開對應的視窗：' + JSON.stringify(title) };
    if (vis(document.querySelector('.launch-picker'))) return { ok: false, why: '選了「' + item + '」選單沒有收起' };
    await real({ click: at(panel.querySelector('.dlg-x')) });
    if (vis(document.querySelector('.gs-panel'))) return { ok: false, why: '關不掉「' + item + '」的視窗' };
  }
  await real({ click: at(tab('夥伴')) });
  ${OK_CATCH_END_JS}`

export default {
  key: 'listTrim',
  kind: '電腦版名單頂端精簡檢查',
  source: probe => listTrimProbeSource(probe),
}
