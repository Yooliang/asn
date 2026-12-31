import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const composeTopProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const panes = () => {
    const out = [], seen = new Set();
    const walk = vn => {
      if (!vn || typeof vn !== 'object' || seen.has(vn)) return;
      seen.add(vn);
      if (vn.component) { const s = vn.component.setupState; if (s && 'composeHint' in s && 'draft' in s) out.push(vn.component); walk(vn.component.subTree) }
      if (Array.isArray(vn.children)) vn.children.forEach(walk);
      if (vn.suspense && vn.suspense.activeBranch) walk(vn.suspense.activeBranch);
    };
    for (const el of document.querySelectorAll('#app, #app > *')) walk(el._vnode);
    return out;
  };
  const elOf = inst => { const el = inst.subTree && inst.subTree.el; return el && el.querySelector ? el : null };
  let inst = null;
  for (let i = 0; i < 60 && !inst; i++) { inst = panes().find(p => { const el = elOf(p); return el && shown(el.querySelector('.composer textarea')) }) || null; if (!inst) await sleep(100) }
  if (!inst) return { ok: false, why: '找不到看得見輸入框的對話窗' };
  const root = elOf(inst);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../../parts/liff.css', location.href).href;
  const loaded = new Promise(r => { link.onload = () => r(true); link.onerror = () => r(false) });
  document.head.appendChild(link);
  if (!await loaded) return { ok: false, why: '載不到 parts/liff.css（可用額度的樣式）' };
  let mod;
  try { mod = await import('/lib/rooms/room-cards.mjs') } catch (e) { return { ok: false, why: '載不到 room-cards.mjs：' + (e && e.message || e) } }
  const rows = [
    { key: 'a', label: '小幫手 · 阿華的 AI', ask: 3, exec: 1, out: false },
    { key: 'b', label: '寫手 · 阿華的 AI', ask: 0, exec: 2, out: true },
    { key: 'c', label: '我的AI（辦公室）', unlimited: true, out: false },
  ];
  Object.defineProperty(inst.slots, 'compose-top', { configurable: true, enumerable: false, writable: true, value: () => [Vue.h(mod.AsnRoomCards, { rows })] });
  const R = e => e.getBoundingClientRect();
  try {
    inst.proxy.$forceUpdate();
    const btn = () => root.querySelector('.room-cards-btn');
    const list = () => root.querySelector('.room-cards-list');
    if (!await until(() => shown(btn()))) return { ok: false, why: '插槽 compose-top 沒有畫出「可用額度」' };
    await sleep(120);
    const ta = R(root.querySelector('.composer textarea')), main = R(root.querySelector('.compose-main')), b = R(btn());
    const at = r => '左 ' + Math.round(r.left) + ' 上 ' + Math.round(r.top) + ' 右 ' + Math.round(r.right) + ' 下 ' + Math.round(r.bottom);
    if (b.bottom > main.top + 1) return { ok: false, why: '「可用額度」要在整條輸入列上方，實際按鈕 ' + at(b) + '、輸入列 ' + at(main) };
    if (b.bottom > ta.top + 1) return { ok: false, why: '「可用額度」要在輸入框上方，實際按鈕 ' + at(b) + '、輸入框 ' + at(ta) };
    if (b.left < main.left + main.width / 2) return { ok: false, why: '「可用額度」要靠右，實際按鈕 ' + at(b) + '、輸入列 ' + at(main) };
    if (b.right > innerWidth + 1) return { ok: false, why: '「可用額度」超出畫面右邊：' + at(b) + '，視窗寬 ' + innerWidth };
    btn().click();
    if (!await until(() => shown(list()))) return { ok: false, why: '按「可用額度」沒有開清單' };
    await sleep(80);
    const l = R(list());
    if (l.left < 0) return { ok: false, why: '清單左緣跑到畫面外：' + at(l) };
    if (l.right > innerWidth + 1) return { ok: false, why: '清單右緣跑到畫面外：' + at(l) + '，視窗寬 ' + innerWidth };
    if (l.top < 0) return { ok: false, why: '清單上緣跑到畫面外：' + at(l) };
    if (l.bottom > b.top + 1) return { ok: false, why: '清單要開在按鈕上方，實際清單 ' + at(l) + '、按鈕 ' + at(b) };
    const names = [...list().querySelectorAll('.room-cards-ai')].map(e => e.textContent.trim());
    if (names.join('|') !== rows.map(r => r.label).join('|')) return { ok: false, why: '清單裡的名字不對：' + names.join('、') };
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    if (!await until(() => !list())) return { ok: false, why: '清單開著按 Esc 沒有關' };
    btn().click();
    if (!await until(() => shown(list()))) return { ok: false, why: '第二次按「可用額度」沒有開清單' };
    const msgs = root.querySelector('.msgs') || root.querySelector('.conv');
    if (!msgs) return { ok: false, why: '找不到訊息區' };
    msgs.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' }));
    if (!await until(() => !list())) return { ok: false, why: '清單開著點訊息區沒有關' };
  } finally {
    delete inst.slots['compose-top'];
    inst.proxy.$forceUpdate();
    link.remove();
  }
  ${OK_CATCH_END_JS}`

const WIDTHS = [500, 900]

export default {
  key: 'composeTop',
  kind: '輸入框上方插槽（LINE 入口「可用額度」）的位置',
  source: () => composeTopProbeSource(),
  scenarios: WIDTHS.flatMap(width => SKIN_PAIRS.map(([skin, label]) => ({
    name: `list-compose-top-${width}-${label}`, page: 'pages/list/list.html', width, height: 640,
    state: { signedIn: true, partnerTab: true, ...(skin === 'line' ? { lineMsgs: true } : { chatMsgs: true }), ...(skin ? { skin } : {}) },
    ready: '#app.win .chat-area .compose-main', probe: { composeTop: true }, shot: `list-compose-top-${width}-${label}.png`,
  }))),
}
