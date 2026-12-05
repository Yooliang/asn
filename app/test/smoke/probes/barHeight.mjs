// 冒煙探測「對話最下面那一條高度一致」（probe.barHeight）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 擁有者：「我可以接受內容變換來變換去，但是不要高度跟著變化」。額度列、等回信、跳轉、存檔、語音、遠端看／打字的那一條（.typing）
// 在電腦與手機都要是同一個高度（--bar-h，含上邊線）；夥伴操作進度可以換行，所以只定最小高度。
// 做法：掛上真的對話窗後，直接改它的狀態讓那一條輪流換成各種內容，每換一次量一次真的版面（getBoundingClientRect），不是只看樣式字。
import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { SLEEP_JS } from '../smoke-probe-js.mjs'

// 條高（--bar-h，含上邊線）；量測用的名稱是真的機器名與夥伴名（30家用、asn西川），遠端狀態列的字取自真的常數
export const BAR_HEIGHT = 32

export const barHeightProbeSource = ({ mode }) => `(async () => {
  try {
  ${SLEEP_JS}
  const phone = ${JSON.stringify(mode)} === 'phone', WANT = ${BAR_HEIGHT};
  const settle = () => sleep(120);
  // 掛上的 Vue 元件實例：從根容器的虛擬節點往下找，找有 barClass 的那一個（＝對話窗）
  const panes = () => {
    const out = [], seen = new Set();
    const walk = vn => {
      if (!vn || typeof vn !== 'object' || seen.has(vn)) return;
      seen.add(vn);
      if (vn.component) { if (vn.component.setupState && 'barClass' in vn.component.setupState) out.push(vn.component); walk(vn.component.subTree) }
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
  // 語音提示（voiceNote）的來源：電腦有語音功能（props.voice），直接改它的提示；手機的測試環境沒有念出功能（props.speakApi），就放一份只有失敗說明欄的最小物件，讓同一個 voiceNote 讀得到
  const origVoice = inst.props.voice, origSpeak = inst.props.speakApi;
  const setVoice = text => { if (origVoice && origVoice.state) origVoice.state.note = text; else inst.props.speakApi = text ? { state: { tts: { key: '', phase: 'idle', error: text } } } : origSpeak };
  const friend = inst.props.friend;
  const reset = async () => {
    S.photoMsg = ''; S.savedHere = false; S.jumpNote = ''; S.remoteBar = null; S.onOpNote(null);
    setVoice('');
    if (friend) friend.waiting = false;
    await settle();
  };
  // 模組：用頁面已載入的那一份（同一個網址，不會再載一次），遠端狀態列的字照真的常數
  let INPUT_TEXT, REMOTE_TEXT, GRACE_AGAIN_LABEL, remoteBarState;
  try {
    ({ INPUT_TEXT } = await import('/lib/term/term-remote-input.mjs'));
    ({ REMOTE_TEXT, remoteBarState } = await import('/lib/term/term-remote.mjs'));
    ({ GRACE_AGAIN_LABEL } = await import('/lib/term/term-grace.mjs'));
  } catch (e) { return { ok: false, why: '載不到遠端狀態列的字：' + (e && e.message || e) } }
  const typingText = INPUT_TEXT.typing('30家用', 'asn西川');
  const remote = (state, o) => async () => { S.setRemoteBar('probe', { ...state, ...o }) };
  const ID = friend ? friend.id : 'x';
  const variants = [
    { name: '額度列', want: 'one', cls: 'usage-strip', set: async () => {} },
    { name: '等回信', want: 'one', set: async () => { friend.waiting = true } },
    { name: '跳轉提示', want: 'one', set: async () => { S.jumpNote = '對方不在你的夥伴名單裡，沒辦法直接開對話。' } },
    { name: '存檔提示', want: 'one', btn: '開啟資料夾', set: async () => { S.photoMsg = '已存到：C:\\\\Users\\\\asn西川\\\\Downloads\\\\ASN\\\\照片 2026-12-05 14.10.33.webp'; S.savedHere = true } },
    { name: '照片提示', want: 'one', set: async () => { S.photoMsg = '這張照片超過 5 MB，沒有送出。' } },
    { name: '語音提示', want: 'one', set: async () => { setVoice('對方結束了通話。') } },
    { name: '夥伴操作（成功一行）', want: 'one', cls: 'typing-op', set: async () => { S.onOpNote({ friendId: ID, b: { text: 'asn西川：已關閉', phase: 'done' } }) } },
    { name: '夥伴操作（進行中）', want: 'one', cls: 'typing-op', set: async () => { S.onOpNote({ friendId: ID, b: { text: 'asn西川：正在關閉視窗…', phase: 'working' } }) } },
    { name: '夥伴操作（長失敗原因）', want: 'wrap', cls: 'typing-op', set: async () => { S.onOpNote({ friendId: ID, b: { text: 'asn西川：沒有成功。那台電腦上找不到這個視窗，可能已經關掉了；請到那台電腦確認視窗還在、名字沒有被改過，再試一次。如果還是不行，請把這一行說明給維護的人。', phase: 'failed' } }) } },
    { name: '遠端：等回應', want: 'one', cls: 'typing-remote', set: remote({ text: REMOTE_TEXT.waiting, level: 'ask' }) },
    { name: '遠端：只看畫面快到期', want: 'one', cls: 'typing-remote', set: remote({ text: REMOTE_TEXT.soon, level: 'warn' }) },
    { name: '遠端：已結束＋重新看', want: 'one', btn: GRACE_AGAIN_LABEL, cls: 'typing-remote', set: remote({ text: '看畫面的時間到了，已經結束。', level: 'warn', restartable: true }) },
    { name: '遠端打字', want: 'one', btn: INPUT_TEXT.stop, cls: 'typing-danger', set: remote({ text: typingText, level: 'danger', stoppable: true }) },
    { name: '遠端打字（含快到期）', want: 'one', btn: INPUT_TEXT.stop, cls: 'typing-danger', set: remote({ text: typingText + '・' + INPUT_TEXT.soon, level: 'danger', stoppable: true }) },
    { name: '遠端打字（機器名很長，字截掉、按鈕還在）', want: 'one', btn: INPUT_TEXT.stop, cls: 'typing-danger', clipped: true, set: remote({ text: INPUT_TEXT.typing('辦公室三樓會議室旁邊那台很久沒重開的舊電腦', 'asn西川很長很長的視窗名字') + '・' + INPUT_TEXT.soon, level: 'danger', stoppable: true }) },
    { name: '遠端打字＋夥伴操作字附在後面', want: 'one', btn: INPUT_TEXT.stop, cls: 'typing-danger', keepText: true, set: async () => { S.setRemoteBar('probe', { text: typingText, level: 'danger', stoppable: true }); S.onOpNote({ friendId: ID, b: { text: 'asn西川：已關閉', phase: 'done' } }) } },
    { name: '遠端打字＋語音提示附在後面', want: 'one', btn: INPUT_TEXT.stop, cls: 'typing-danger', keepText: true, set: async () => { S.setRemoteBar('probe', { text: typingText, level: 'danger', stoppable: true }); setVoice('麥克風沒有授權。請到 Windows「設定」開啟麥克風權限，再按一次麥克風。') } },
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
    if (v.want === 'one' && Math.abs(h - WANT) > 0.01) fail('高度 ' + h + '，應該是 ' + WANT);
    if (v.want === 'wrap' && !(h > WANT)) fail('長字應該換行變高，實際高度 ' + h);
    if (v.want === 'wrap' && b.scrollHeight > b.clientHeight + 1) fail('換行的字被切掉了（scrollHeight ' + b.scrollHeight + ' > ' + b.clientHeight + '）');
    if (v.btn) {
      const btn = [...b.querySelectorAll('button')].find(x => x.textContent.trim() === v.btn);
      if (!btn) fail('找不到按鈕「' + v.btn + '」');
      else { const br = btn.getBoundingClientRect(); if (br.right > r.right + 0.5 || br.left < r.left - 0.5 || br.top < r.top - 0.5 || br.bottom > r.bottom + 0.5) fail('按鈕「' + v.btn + '」沒有完整留在條裡（按鈕 ' + Math.round(br.left) + '～' + Math.round(br.right) + '、條 ' + Math.round(r.left) + '～' + Math.round(r.right) + '，上下 ' + Math.round(br.top - r.top) + '／' + Math.round(r.bottom - br.bottom) + '）') }
    }
    if (v.clipped) {
      const t = b.querySelector('.bar-text');
      if (!t || !(t.scrollWidth > t.clientWidth)) fail('字很長時應該用「…」截尾（.bar-text 要放不下）');
    }
    if (v.keepText) {
      // 附在後面的字（語音提示、夥伴操作進度）要先縮；打字中的警示不能被它擠成截尾或零寬
      const t = b.querySelector('.bar-text'), ex = b.querySelector('.typing-extra');
      if (!t || !ex) fail('找不到主要文字或附加字');
      else if (t.scrollWidth > t.clientWidth + 1) fail('附加字把主要文字擠到截尾（主要文字寬 ' + t.clientWidth + '、需要 ' + t.scrollWidth + '）');
    }
    if (v.want === 'one' && b.scrollWidth > b.clientWidth + 1) fail('內容橫向溢出（scrollWidth ' + b.scrollWidth + ' > ' + b.clientWidth + '）');
  }
  // 額度列整條都是用量列：手機整條可按（升起抽屜）
  await reset();
  const strip = bar(), ub = strip.querySelector('.usage-bar');
  if (!ub) bad.push('額度列：條裡沒有用量列');
  else {
    const sr = strip.getBoundingClientRect(), ur = ub.getBoundingClientRect(), cs = getComputedStyle(strip);
    const inner = sr.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth);
    if (Math.abs(ur.height - inner) > 0.5) bad.push('額度列：用量列沒有撐滿整條（用量列 ' + ur.height + '、條內 ' + inner + '）');
    if (phone && getComputedStyle(ub).cursor !== 'pointer') bad.push('手機額度列整條要能按（cursor 要是 pointer）');
  }
  // 額度列關掉時不佔位
  const hadUsageBar = inst.props.usageBar;
  inst.props.usageBar = false; await settle();
  const off = bar(), offR = off.getBoundingClientRect();
  if (getComputedStyle(off).display !== 'none' || offR.height !== 0) bad.push('額度列關掉時應該整條不佔位（display:none），實際 display ' + getComputedStyle(off).display + '、高 ' + offR.height);
  inst.props.usageBar = hadUsageBar; await settle();
  await reset();
  if (bad.length) return { ok: false, why: bad.join('；') + '｜量到：' + rows.join('、') };
  return { ok: true, why: rows.join('、') };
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
