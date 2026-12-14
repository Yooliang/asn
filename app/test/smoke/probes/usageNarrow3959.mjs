import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { LTERM_NODE, LTERM_PARTNERS } from '../smoke-desk-term.mjs'

const CHAT_ID = `${LTERM_NODE}/${LTERM_PARTNERS.demo}`
const ACCOUNT_EMAIL = 'a.very.long.account.name.for.narrow.window@example.com'

export const usageNarrow3959ProbeSource = (opts = {}) => `(async () => {
  try {
  ${SLEEP_JS}
  const mode = ${JSON.stringify(opts.mode ?? 'list')}, skin = ${JSON.stringify(opts.skin ?? '')};
  const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
  if (mode === 'desk') {
    if (skin) document.documentElement.dataset.skin = skin;
    const push = p => { for (const fn of (globalThis.__smokeListeners?.['asn:state'] || [])) fn({ event: 'asn:state', payload: p }) };
    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) { ready = (globalThis.__smokeListeners?.['asn:state'] || []).length > 0; if (!ready) await sleep(100) }
    if (!ready) return { ok: false, why: '獨立對話視窗沒有訂名單快照' };
    push({ friends: [{ id: ${JSON.stringify(CHAT_ID)}, nick: 'demo', agent: 'demo', partnerId: ${JSON.stringify(LTERM_PARTNERS.demo)}, node: ${JSON.stringify(LTERM_NODE)}, engine: 'claude', status: 'online', unread: 0, psm: '', cwd_label: 'demo' }], me: { nick: '我', status: 'online' }, selfNode: ${JSON.stringify(LTERM_NODE)}, windowName: '', ui: {}, signedIn: true, compactLimit: 3, usageAccounts: { ${JSON.stringify(CHAT_ID)}: { vendor: 'claude', email: ${JSON.stringify(ACCOUNT_EMAIL)} } } });
  }
  const panes = () => {
    const out = [], seen = new Set();
    const walk = vn => {
      if (!vn || typeof vn !== 'object' || seen.has(vn)) return;
      seen.add(vn);
      if (vn.component) { if (vn.component.setupState && 'barLook' in vn.component.setupState) out.push(vn.component); walk(vn.component.subTree) }
      if (Array.isArray(vn.children)) vn.children.forEach(walk);
      if (vn.suspense && vn.suspense.activeBranch) walk(vn.suspense.activeBranch);
    };
    for (const el of document.querySelectorAll('#app, #app > *')) walk(el._vnode);
    return out;
  };
  let inst = null;
  for (let i = 0; i < 60 && !inst; i++) { inst = panes().find(p => p.props && p.props.friend) || null; if (!inst) await sleep(100) }
  if (!inst) return { ok: false, why: '找不到掛上的對話窗' };
  const friend = inst.props.friend;
  friend.usage = { has: true, compact: 2, compactLimit: 3, tokens: { total: 66230000 }, ageSec: 40, calc: 'idle' };
  friend.contextPct = 100;
  await sleep(200);
  const bar = [...document.querySelectorAll('.usage-bar')].find(shown);
  if (!bar) return { ok: false, why: '窄版對話底部找不到用量列' };
  const bad = [], seen = [];
  if (mode === 'desk') {
    if (!bar.classList.contains('is-desk')) bad.push('獨立對話視窗的用量列沒有掛 is-desk（實際 ' + bar.className + '）');
    const acct = bar.querySelector('.usage-acct');
    if (!acct || !shown(acct)) bad.push('獨立對話視窗的用量列沒有帳號欄');
    else if (acct.getAttribute('title') !== ${JSON.stringify(ACCOUNT_EMAIL)}) bad.push('帳號欄不是快照給的長信箱：' + acct.getAttribute('title'));
    else if (acct.getBoundingClientRect().width < 36) bad.push('帳號欄被擠到只剩 ' + Math.round(acct.getBoundingClientRect().width) + 'px，信箱看不見');
  } else {
    if (!bar.classList.contains('is-phone')) bad.push('清單頁窄版的用量列沒有掛 is-phone（實際 ' + bar.className + '）');
    if (bar.querySelector('.usage-acct')) bad.push('清單頁窄版不該有帳號欄');
  }
  const parts = [...(mode === 'desk' ? [['帳號', '.usage-acct']] : []), ['壓縮', '.usage-compact'], ['累積', '.usage-tokens'], ['進度條', '.usage-ctx .usage-meter'], ['百分比', '.usage-ctx > b']];
  for (const [partLabel, sel] of parts) {
    const e = bar.querySelector(sel);
    if (!e || !shown(e)) { bad.push(partLabel + '不見了'); continue }
    const r = e.getBoundingClientRect();
    seen.push(partLabel + ' ' + Math.round(r.left) + '～' + Math.round(r.right));
    if (r.left < -0.5 || r.right > innerWidth + 0.5) bad.push(partLabel + '超出視窗（' + Math.round(r.left) + '～' + Math.round(r.right) + '，視窗寬 ' + innerWidth + '）');
    if (partLabel === '進度條' && r.width < 16) bad.push('進度條只剩 ' + Math.round(r.width) + 'px');
    if (partLabel === '百分比' && e.textContent.trim() !== '100%') bad.push('百分比不是 100%：' + e.textContent.trim());
  }
  if (bar.scrollWidth > bar.clientWidth + 1) bad.push('用量列內容橫向溢出（scrollWidth ' + bar.scrollWidth + ' > ' + bar.clientWidth + '）');
  if (bad.length) return { ok: false, why: bad.join('；') + '｜量到：' + seen.join('、') + '，視窗寬 ' + innerWidth };
  return { ok: true, why: '用量列各欄都在視窗內：' + seen.join('、') + '，視窗寬 ' + innerWidth };
  ${CATCH_END_JS}`

const SKINS = [['aero', {}], ['modern', { skin: 'modern' }], ['line', { skin: 'line', lineMsgs: true }]]
const WIDTHS = [360, 390]

export default {
  key: 'usageNarrow3959',
  kind: '電腦窄版用量列不被切掉檢查',
  source: probe => usageNarrow3959ProbeSource(probe?.usageNarrow3959),
  scenarios: [
    ...WIDTHS.flatMap(width => SKINS.map(([skin, extra]) => ({
      name: `list-usage-narrow-${width}-${skin}`, page: 'pages/list/list.html', width, height: 780,
      state: { signedIn: true, partnerTab: true, chatMsgs: !extra.lineMsgs, ...extra },
      ready: '#app.win .chat-area .m-chathead', probe: { usageNarrow3959: { mode: 'list' } },
    }))),
    ...WIDTHS.flatMap(width => SKINS.map(([skin, extra]) => ({
      name: `chat-usage-narrow-${width}-${skin}`, page: `pages/chat/chat.html?id=${encodeURIComponent(CHAT_ID)}`, width, height: 780,
      state: { signedIn: true, dtermLocal: true, ...(extra.skin ? { skin: extra.skin } : {}) },
      ready: '#app.win', probe: { usageNarrow3959: { mode: 'desk', skin: extra.skin ?? '' } },
    }))),
  ],
}
