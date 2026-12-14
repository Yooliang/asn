import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const usageNarrow3959ProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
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
  const bar = [...document.querySelectorAll('.chat-area .usage-bar')].find(shown);
  if (!bar) return { ok: false, why: '窄版對話底部找不到用量列' };
  const parts = [['壓縮', '.usage-compact'], ['累積', '.usage-tokens'], ['進度條', '.usage-ctx .usage-meter'], ['百分比', '.usage-ctx > b']];
  const bad = [], seen = [];
  for (const [name, sel] of parts) {
    const e = bar.querySelector(sel);
    if (!e || !shown(e)) { bad.push(name + '不見了'); continue }
    const r = e.getBoundingClientRect();
    seen.push(name + ' ' + Math.round(r.left) + '～' + Math.round(r.right));
    if (r.left < -0.5 || r.right > innerWidth + 0.5) bad.push(name + '超出視窗（' + Math.round(r.left) + '～' + Math.round(r.right) + '，視窗寬 ' + innerWidth + '）');
    if (name === '進度條' && r.width < 16) bad.push('進度條只剩 ' + Math.round(r.width) + 'px');
    if (name === '百分比' && e.textContent.trim() !== '100%') bad.push('百分比不是 100%：' + e.textContent.trim());
  }
  if (bar.scrollWidth > bar.clientWidth + 1) bad.push('用量列內容橫向溢出（scrollWidth ' + bar.scrollWidth + ' > ' + bar.clientWidth + '）');
  if (bad.length) return { ok: false, why: bad.join('；') + '｜量到：' + seen.join('、') + '，視窗寬 ' + innerWidth };
  return { ok: true, why: '用量列四欄都在視窗內：' + seen.join('、') + '，視窗寬 ' + innerWidth };
  ${CATCH_END_JS}`

const SKINS = [['aero', {}], ['modern', { skin: 'modern' }], ['line', { skin: 'line', lineMsgs: true }]]
const WIDTHS = [360, 390]

export default {
  key: 'usageNarrow3959',
  kind: '電腦窄版用量列不被切掉檢查',
  source: () => usageNarrow3959ProbeSource(),
  scenarios: WIDTHS.flatMap(width => SKINS.map(([skin, extra]) => ({
    name: `list-usage-narrow-${width}-${skin}`, page: 'pages/list/list.html', width, height: 780,
    state: { signedIn: true, partnerTab: true, chatMsgs: !extra.lineMsgs, ...extra },
    ready: '#app.win .chat-area .m-chathead', probe: { usageNarrow3959: true },
  }))),
}
