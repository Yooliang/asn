// 冒煙探測「對話最下面那一條高度一致」（probe.barHeight）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 擁有者：「我可以接受內容變換來變換去，但是不要高度跟著變化」。額度列、等回信、跳轉、存檔、照片、語音、夥伴操作、遠端看／打字的那一條（.typing）
// 在電腦與手機都要是同一個高度（--bar-h，含上邊線）；一律一行、字多了用「…」截尾、條上沒有任何按鈕（開發紀律四之二）。
// 做法：掛上真的對話窗後，直接用底部條的固定函式（setup 裡的 say／bar）與各來源的現有入口讓那一條輪流換成各種內容，每換一次量一次真的版面（getBoundingClientRect），不是只看樣式字。
// 手機另外量額度列的點擊範圍：視覺高度 32px，但手指點得到的範圍要 ≥ 40px（用 elementFromPoint 一格一格探）。
import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { SLEEP_JS } from '../smoke-probe-js.mjs'

// 條高（--bar-h，含上邊線）；手機額度列的最小點擊範圍；量測用的名稱是真的機器名與夥伴名（30家用、asn西川），遠端狀態列的字取自真的常數
export const BAR_HEIGHT = 32
export const TAP_MIN = 40

export const barHeightProbeSource = ({ mode }) => `(async () => {
  try {
  ${SLEEP_JS}
  const phone = ${JSON.stringify(mode)} === 'phone', WANT = ${BAR_HEIGHT}, TAP_MIN = ${TAP_MIN};
  const settle = () => sleep(120);
  // 掛上的 Vue 元件實例：從根容器的虛擬節點往下找，找有 barLook 的那一個（＝對話窗）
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
  const rootOf = inst => { const el = inst.vnode.el && inst.vnode.el.querySelector ? inst.vnode.el : (inst.subTree.el && inst.subTree.el.querySelector ? inst.subTree.el : null); return el };
  const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
  let inst = null;
  for (let i = 0; i < 60 && !inst; i++) { inst = panes().find(p => { const r = rootOf(p); return r && shown(r.querySelector('.typing, .usage-strip')) }) || null; if (!inst) await sleep(100) }
  if (!inst) return { ok: false, why: '找不到掛上的對話窗（或最下面那一條）；找到 ' + panes().length + ' 個對話窗' };
  const S = inst.setupState, root = rootOf(inst);
  const bar = () => root.querySelector('.typing');
  // 語音提示的來源：電腦有語音功能（props.voice），直接改它的提示；手機的測試環境沒有念出功能（props.speakApi），就放一份只有失敗說明欄的最小物件，讓同一個來源讀得到
  const origVoice = inst.props.voice, origSpeak = inst.props.speakApi;
  const setVoice = text => { if (origVoice && origVoice.state) origVoice.state.note = text; else inst.props.speakApi = text ? { state: { tts: { key: '', phase: 'idle', error: text } } } : origSpeak };
  const friend = inst.props.friend;
  const reset = async () => {
    for (const it of S.bar.list()) S.bar.withdraw(it.key);
    S.onOpNote(null);
    setVoice('');
    if (friend) friend.waiting = false;
    await settle();
  };
  // 模組：用頁面已載入的那一份（同一個網址，不會再載一次），遠端狀態列的字照真的常數
  let INPUT_TEXT, REMOTE_TEXT, BAR_PRIORITY;
  try {
    ({ INPUT_TEXT } = await import('/lib/term/term-remote-input.mjs'));
    ({ REMOTE_TEXT } = await import('/lib/term/term-remote.mjs'));
    ({ BAR_PRIORITY } = await import('/lib/status/bar-status.mjs'));
  } catch (e) { return { ok: false, why: '載不到遠端狀態列的字：' + (e && e.message || e) } }
  const typingText = INPUT_TEXT.typing('30家用', 'asn西川');
  const LONG_PATH = '已存到：C:\\\\Users\\\\asn西川\\\\Downloads\\\\ASN\\\\照片 2026-12-05 14.10.33.webp';
  const LONG_FAIL = 'asn西川：沒有成功。那台電腦上找不到這個視窗，可能已經關掉了；請到那台電腦確認視窗還在、名字沒有被改過，再試一次。如果還是不行，請把這一行說明給維護的人。';
  const remote = (state, o) => async () => { S.setRemoteBar('probe', { ...state, ...o }) };
  const say = o => async () => { S.say({ seconds: 0, ...o }) };
  const ID = friend ? friend.id : 'x';
  const variants = [
    { name: '額度列', cls: 'usage-strip', set: async () => {} },
    { name: '等回信', set: async () => { friend.waiting = true } },
    { name: '跳轉提示', set: say({ key: 'jump', text: '對方不在你的夥伴名單裡，沒辦法直接開對話。', priority: BAR_PRIORITY.other }) },
    { name: '存檔提示（路徑很長，字截掉）', cls: 'typing-op', clipped: true, set: say({ key: 'save', text: LONG_PATH, tone: 'ok', priority: BAR_PRIORITY.save }) },
    { name: '照片提示（失敗）', cls: 'typing-op', set: say({ key: 'photo', text: '這張照片超過 5 MB，沒有送出。', tone: 'fail', priority: BAR_PRIORITY.failure }) },
    { name: '語音提示', set: async () => { setVoice('對方結束了通話。') } },
    { name: '夥伴操作（成功一行）', cls: 'typing-op', set: async () => { S.onOpNote({ friendId: ID, b: { text: 'asn西川：已關閉', phase: 'done' } }) } },
    { name: '夥伴操作（進行中）', cls: 'typing-op', set: async () => { S.onOpNote({ friendId: ID, b: { text: 'asn西川：正在關閉視窗…', phase: 'working' } }) } },
    { name: '夥伴操作（長失敗原因，字截掉）', cls: 'typing-op', clipped: true, set: async () => { S.onOpNote({ friendId: ID, b: { text: LONG_FAIL, phase: 'failed' } }) } },
    { name: '遠端：等回應', cls: 'typing-remote', set: remote({ text: REMOTE_TEXT.waiting, level: 'ask' }) },
    { name: '遠端：只看畫面快到期', cls: 'typing-remote', set: remote({ text: REMOTE_TEXT.soon, level: 'warn' }) },
    { name: '遠端：已結束', cls: 'typing-remote', set: remote({ text: '看畫面的時間到了，已經結束。', level: 'warn', restartable: true }) },
    { name: '遠端打字', cls: 'typing-danger', set: remote({ text: typingText, level: 'danger' }) },
    { name: '遠端打字（含快到期）', cls: 'typing-danger', set: remote({ text: typingText + '・' + INPUT_TEXT.soon, level: 'danger' }) },
    { name: '遠端打字（機器名很長，字截掉）', cls: 'typing-danger', clipped: true, set: remote({ text: INPUT_TEXT.typing('辦公室三樓會議室旁邊那台很久沒重開的舊電腦', 'asn西川很長很長的視窗名字') + '・' + INPUT_TEXT.soon, level: 'danger' }) },
    { name: '遠端打字＋夥伴操作＋語音（只顯示最優先的打字警示）', cls: 'typing-danger', only: typingText, set: async () => { S.setRemoteBar('probe', { text: typingText, level: 'danger' }); S.onOpNote({ friendId: ID, b: { text: 'asn西川：已關閉', phase: 'done' } }); setVoice('麥克風沒有授權。請到 Windows「設定」開啟麥克風權限，再按一次麥克風。') } },
  ];
  const rows = [], bad = [];
  for (const v of variants) {
    await reset();
    try { await v.set() } catch (e) { return { ok: false, why: '「' + v.name + '」換不上去：' + (e && e.message || e) } }
    await settle();
    const b = bar(), r = b.getBoundingClientRect();
    const h = Math.round(r.height * 100) / 100;
    rows.push(v.name + '＝' + h);
    const fail = why => bad.push(v.name + '：' + why);
    if (v.cls && !b.classList.contains(v.cls)) fail('應該是 ' + v.cls + '，實際 class 是「' + b.className + '」');
    if (Math.abs(h - WANT) > 0.01) fail('高度 ' + h + '，應該是 ' + WANT);
    if (b.querySelector('button')) fail('條上不准有按鈕');
    if (v.clipped) {
      const t = b.querySelector('.bar-text');
      if (!t || !(t.scrollWidth > t.clientWidth)) fail('字很長時應該用「…」截尾（.bar-text 要放不下）');
    }
    if (v.only) {
      const t = b.querySelector('.bar-text');
      if (!t || t.textContent.trim() !== v.only) fail('同時有好幾則時只顯示最優先的那一則，實際是「' + (t && t.textContent.trim()) + '」');
    }
    if (b.scrollWidth > b.clientWidth + 1) fail('內容橫向溢出（scrollWidth ' + b.scrollWidth + ' > ' + b.clientWidth + '）');
  }
  // 額度列整條都是用量列：手機整條可按（升起抽屜）；視覺高度 32px，手機點得到的範圍要 ≥ TAP_MIN
  await reset();
  const strip = bar(), ub = strip.querySelector('.usage-bar');
  let tapNote = '';
  if (!ub) bad.push('額度列：條裡沒有用量列');
  else {
    const sr = strip.getBoundingClientRect(), ur = ub.getBoundingClientRect(), cs = getComputedStyle(strip);
    const inner = sr.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth);
    if (Math.abs(ur.height - inner) > 0.5) bad.push('額度列：用量列沒有撐滿整條（用量列 ' + ur.height + '、條內 ' + inner + '）');
    if (phone) {
      if (getComputedStyle(ub).cursor !== 'pointer') bad.push('手機額度列整條要能按（cursor 要是 pointer）');
      const x = Math.round(ur.left + ur.width / 2);
      let tap = 0;
      for (let y = Math.floor(ur.top) - 10; y <= Math.ceil(ur.bottom) + 10; y++) { const el = document.elementFromPoint(x, y); if (el && (el === ub || ub.contains(el))) tap++ }
      tapNote = '點擊範圍＝' + tap;
      if (tap < TAP_MIN) bad.push('手機額度列點擊範圍只有 ' + tap + 'px，要 ≥ ' + TAP_MIN + 'px（視覺高度仍是 ' + WANT + 'px）');
    }
  }
  // 額度列關掉時不佔位
  const hadUsageBar = inst.props.usageBar;
  inst.props.usageBar = false; await settle();
  const off = bar(), offR = off.getBoundingClientRect();
  if (getComputedStyle(off).display !== 'none' || offR.height !== 0) bad.push('額度列關掉時應該整條不佔位（display:none），實際 display ' + getComputedStyle(off).display + '、高 ' + offR.height);
  inst.props.usageBar = hadUsageBar; await settle();
  await reset();
  if (bad.length) return { ok: false, why: bad.join('；') + '｜量到：' + rows.join('、') };
  return { ok: true, why: rows.join('、') + (tapNote ? '、' + tapNote : '') };
  } catch (e) { return { ok: false, why: '檢查出錯：' + (e && e.message || e) } }
})()`

const scenarios = []
for (const [skin, label] of SKIN_PAIRS) {
  const s = skin ? { skin } : {}
  scenarios.push(
    { name: `list-bar-height-${label}`, page: 'pages/list/list.html', width: 1100, height: 700, state: { signedIn: true, partnerTab: true, ...s }, ready: '#app.win .actionbar', probe: { barHeight: { mode: 'desk' } } },
    { name: `m-bar-height-${label}`, page: 'pages/m/m.html', width: 390, height: 844, state: { signedIn: true, mbar: 'claude', chatMsgs: true, ...s }, ready: '#app.m .m-chat .chatpane', probe: { barHeight: { mode: 'phone' } } },
  )
}

export default {
  key: 'barHeight',
  kind: '底部列高度一致檢查',
  source: probe => barHeightProbeSource(probe.barHeight),
  scenarios,
}
