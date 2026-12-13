// 冒煙探測「對話最下面那一條高度一致」（probe.barHeight）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 擁有者：「我可以接受內容變換來變換去，但是不要高度跟著變化」。額度列、等回信、跳轉、存檔、照片、語音、夥伴操作、遠端看／打字的那一條（.typing）
// 在電腦與手機都要是同一個高度（--bar-h，含上邊線）；一律一行、字多了用「…」截尾、條上沒有任何按鈕（開發紀律四之二）。
// 做法：掛上真的對話窗後，直接用底部條的固定函式（setup 裡的 say／bar）與各來源的現有入口讓那一條輪流換成各種內容，每換一次量一次真的版面（getBoundingClientRect），不是只看樣式字。
// 電腦版另加「別台連線」（beingViewed）幾種內容，並用真排版量名字與「正在遠端…」之間的空隙（jsdom 量不到空白被吃掉，見 term-viewed.mjs）。
// 手機另外量額度列的點擊範圍：視覺高度 32px，上下各補 4px 的 ::before（宣告共 40px，由 bar-guard.test.mjs 守）；真瀏覽器用 elementFromPoint 一格一格探。
// 已知取捨（領隊與擁有者知情）：條貼著螢幕底邊，下方那 4px 在畫面外點不到，所以實際量到的可點範圍是 35px，低於畫面規範「手機最小觸控目標 40px」；
// 要再多只能往上吃掉輸入列工具鈕（44px 高）的底部（會搶走工具鈕的點擊），沒有做。下面的 35 是實測值，不是規範值。
import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { SLEEP_JS } from '../smoke-probe-js.mjs'

// 條高（--bar-h，含上邊線）。量測用的名稱照一般機器名與夥伴名的長度（客廳電腦、asn阿藍），遠端狀態列的字取自真的常數
export const BAR_HEIGHT = 32
// 規範的手機最小觸控目標（畫面規範第二節「手機最小觸控目標 40px 高」）：實測沒有達到，留在這裡只是為了讓報告與探測失敗訊息對照
export const PHONE_TAP_SPEC = 40
// 手機額度列在畫面底邊時實測可點的範圍：上方補的 4px ＋ 用量列 31px（條高 32 扣掉上邊線 1px）＝ 35px。
// 出處：2026-12-06 用 probe-tap 腳本在真瀏覽器（手機寬 390、aero）對 .typing .usage-bar 逐像素 elementFromPoint 量到，三套外觀一樣。探測用它當下限：再變小就紅
export const PHONE_TAP_MEASURED_MIN = 35

export const barHeightProbeSource = ({ mode }) => `(async () => {
  try {
  ${SLEEP_JS}
  const phone = ${JSON.stringify(mode)} === 'phone', WANT = ${BAR_HEIGHT}, TAP_MIN = ${PHONE_TAP_MEASURED_MIN}, TAP_SPEC = ${PHONE_TAP_SPEC};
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
  let viewedRef = null;   // 電腦版：名單頁收「別台連線」名單的那個 ref（手機不給）
  const reset = async () => {
    for (const it of S.bar.list()) S.bar.withdraw(it.key);
    S.onOpNote(null);
    setVoice('');
    if (friend) friend.waiting = false;
    if (viewedRef) viewedRef.value = [];
    await settle();
  };
  // 模組：用頁面已載入的那一份（同一個網址，不會再載一次），遠端狀態列的字照真的常數
  let INPUT_TEXT, REMOTE_TEXT, BAR_PRIORITY, remoteBarState, sendError;
  try {
    ({ INPUT_TEXT, sendError } = await import('/lib/term/term-remote-input.mjs'));
    ({ REMOTE_TEXT, remoteBarState } = await import('/lib/term/term-remote.mjs'));
    ({ BAR_PRIORITY } = await import('/lib/status/bar-status.mjs'));
  } catch (e) { return { ok: false, why: '載不到遠端狀態列的字：' + (e && e.message || e) } }
  // 正在打字時條上不寫字（#2762）；遠端狀態的條一律由真的 remoteBarState 算出來（打字送不出去的紅字、等待中快到期的固定尾巴、打字中快到期），不手寫
  const MAIN = { waiting: INPUT_TEXT.waiting };
  const typing = o => remoteBarState({ phase: 'typing', soon: false, note: '', warn: '', main: MAIN, ...o });
  // 打字送不出去的紅字：Rust 端回的白話（view_input.rs 的 TOO_FAST、TOO_LONG、TOO_MUCH）；很長的那一條是三句接在一起（真的字，只是放不下一行）
  const SEND_FAIL = sendError(new Error('打太快了，這段沒有送出，請再試一次'));
  const SEND_FAIL_LONG = ['打太快了，這段沒有送出，請再試一次', '一次貼上的字太多，這段沒有送出，請分段貼上', '這次打字的字數到上限了，這段沒有送出，請結束後再開一次'].map(sendError).join('；');
  const WAIT_SOON = remoteBarState({ phase: 'waiting', soon: true, note: '', warn: '', main: { waiting: REMOTE_TEXT.waiting } });
  const LONG_PATH = '已存到：D:\\\\work\\\\asn阿藍\\\\Downloads\\\\ASN\\\\' + '十二月份各案場電費單彙整'.repeat(10) + '\\\\照片 2026-12-05 14.10.33.webp';
  const LONG_FAIL = 'asn阿藍：沒有成功。那台電腦上找不到這個視窗，可能已經關掉了；請到那台電腦確認視窗還在、名字沒有被改過，再試一次。如果還是不行，請把這一行說明給維護的人。';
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
    { name: '夥伴操作（成功一行）', cls: 'typing-op', set: async () => { S.onOpNote({ friendId: ID, b: { text: 'asn阿藍：已關閉', phase: 'done' } }) } },
    { name: '夥伴操作（進行中）', cls: 'typing-op', set: async () => { S.onOpNote({ friendId: ID, b: { text: 'asn阿藍：正在關閉視窗…', phase: 'working' } }) } },
    { name: '夥伴操作（長失敗原因，字截掉）', cls: 'typing-op', clipped: true, set: async () => { S.onOpNote({ friendId: ID, b: { text: LONG_FAIL, phase: 'failed' } }) } },
    { name: '遠端：等回應', cls: 'typing-remote', set: remote({ text: REMOTE_TEXT.waiting, level: 'ask' }) },
    { name: '遠端：只看畫面快到期', cls: 'typing-remote', set: remote({ text: REMOTE_TEXT.soon, level: 'warn' }) },
    { name: '遠端：已結束', cls: 'typing-remote', set: remote({ text: '看畫面的時間到了，已經結束。', level: 'warn', restartable: true }) },
    { name: '遠端：等待中快到期（固定尾巴不截）', cls: 'typing-remote', tailFixed: '・' + INPUT_TEXT.soon, set: remote(WAIT_SOON) },
    { name: '遠端：正在打字（條上不寫字，回到額度列）', cls: 'usage-strip', set: async () => { S.setRemoteBar('probe', typing()) } },
    { name: '遠端：正在打字，快到期', cls: 'typing-warn', only: INPUT_TEXT.soon, set: async () => { S.setRemoteBar('probe', typing({ soon: true })) } },
    { name: '遠端：打字送不出去（紅字）', cls: 'typing-danger', only: SEND_FAIL, set: async () => { S.setRemoteBar('probe', typing({ warn: SEND_FAIL })) } },
    { name: '遠端：打字送不出去（說明很長，字截掉）', cls: 'typing-danger', clipped: true, set: async () => { S.setRemoteBar('probe', typing({ warn: SEND_FAIL_LONG })) } },
    { name: '打字送不出去＋夥伴操作＋語音（只顯示最優先的紅字）', cls: 'typing-danger', only: SEND_FAIL, set: async () => { S.setRemoteBar('probe', typing({ warn: SEND_FAIL })); S.onOpNote({ friendId: ID, b: { text: 'asn阿藍：已關閉', phase: 'done' } }); setVoice('麥克風沒有授權。請到 Windows「設定」開啟麥克風權限，再按一次麥克風。') } },
  ];
  // 別台電腦連到這台（只有電腦版有 beingViewed，手機不給）：條上寫「名字 正在遠端查看／操控」，紅色（danger）、一行、沒有按鈕。
  // 名單換在名單頁收事件的那個 ref（Rust 事件寫的那一份，名單頁再傳給對話窗）：直接改對話窗的 props，名單頁一重畫就被蓋回去（實測連做 40 次會有 1 次）。
  // 條上分兩段：名字（.bar-text）＋固定尾巴，名字與尾巴之間的空白算在名字那一段（見 term-viewed.mjs）
  if (!phone) {
    try { ({ beingViewed: viewedRef } = await import('/pages/list/core-roster.mjs')) } catch (e) { return { ok: false, why: '載不到名單頁的別台連線名單：' + (e && e.message || e) } }
    if (!viewedRef || !Array.isArray(viewedRef.value)) return { ok: false, why: '名單頁的別台連線名單不是預期的形狀（要是裝著陣列的 ref）' };
  }
  const viewer = (id, who, input) => ({ id, who, window: 'asn阿藍', input, partnerId: null });
  const setViewed = list => async () => { viewedRef.value = list };
  const VIEWED_WHO = '客廳電腦（指紋 1a2b3c4d）', VIEWED_LONG_WHO = '辦公室三樓會議室旁邊那台很久沒重開的舊電腦'.repeat(3) + '（指紋 1a2b3c4d，第一次連線）';
  if (!phone) variants.push(
    { name: '別台連線：只看畫面', cls: 'typing-danger', gap: true, tailFixed: '正在遠端查看', only: VIEWED_WHO + ' 正在遠端查看', set: setViewed([viewer('v1', VIEWED_WHO, false)]) },
    { name: '別台連線：打字', cls: 'typing-danger', gap: true, tailFixed: '正在遠端操控', only: VIEWED_WHO + ' 正在遠端操控', set: setViewed([viewer('v1', VIEWED_WHO, true)]) },
    // 多位：名字後面直接接「等 3 人…」，名字那一段結尾沒有空白（打字的排前面：手機）
    { name: '別台連線：3 人', cls: 'typing-danger', tailFixed: '等 3 人正在遠端操控', midIs: '手機', only: '手機等 3 人正在遠端操控', set: setViewed([viewer('v1', '筆電', false), viewer('v2', '手機', true), viewer('v3', '平板', false)]) },
    { name: '別台連線：名字很長，字截掉', cls: 'typing-danger', clipped: true, tailFixed: '正在遠端操控', set: setViewed([viewer('v1', VIEWED_LONG_WHO, true)]) },
  );
  const rows = [], bad = [], gaps = [];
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
      const all = b.textContent.replace(/\\s+/g, ' ').trim();
      if (all !== v.only) fail('同時有好幾則時只顯示最優先的那一則，實際是「' + all + '」');
    }
    // 固定尾巴（目前沒有來源用固定頭）：等待中快到期的「・1 分鐘後結束」與別台連線的「正在遠端查看／操控」，要完整、不被截、不被擠出條外；多位時名字那一段結尾不能有空白（直接接「等 n 人…」）
    if (v.tailFixed) {
      const kids = [...b.children], bt = b.getBoundingClientRect(), cs = getComputedStyle(b);
      const innerRight = bt.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth), k = kids[kids.length - 1];
      if (kids.length !== 2 || kids[0].className !== 'bar-text' || k.textContent !== v.tailFixed) fail('條上的段落不對：應該剛好是「中間」「' + v.tailFixed + '」（尾巴開頭不帶空白），實際是 ' + kids.length + ' 段：' + kids.map(x => '「' + x.textContent.slice(0, 12) + '」').join(''));
      else {
        const r = k.getBoundingClientRect();
        if (k.scrollWidth > k.clientWidth + 1 || r.right > innerRight + 0.5) fail('固定的「' + k.textContent + '」被截掉或擠出條外（右緣 ' + Math.round(r.right) + '，條內右緣 ' + Math.round(innerRight) + '）');
      }
    }
    if (v.midIs !== undefined) {
      const t = b.querySelector('.bar-text');
      if (!t || t.textContent !== v.midIs) fail('名字那一段應該剛好是「' + v.midIs + '」（結尾沒有空白），實際是「' + (t ? t.textContent : '沒有 .bar-text') + '」');
    }
    // 名字與「正在遠端…」之間要有空隙：量真排版，名字最後一個字的右緣到固定尾巴第一個字的左緣，至少 2px（12px 字級一個空白約 3～4px）。
    // 兩段的文字節點各取「最後／第一個非空白字」：尾巴開頭的空白被瀏覽器吃掉時（沒修的版本）量到約 0
    if (v.gap) {
      const kids = [...b.children];
      const ink = (el, last) => {
        const n = el && el.firstChild; if (!n || n.nodeType !== 3) return null;
        const i = last ? n.textContent.search(/\\S\\s*$/) : n.textContent.search(/\\S/); if (i < 0) return null;
        const g = document.createRange(); g.setStart(n, i); g.setEnd(n, i + 1); return g.getBoundingClientRect();
      };
      const a = kids.length === 2 ? ink(kids[0], true) : null, c = kids.length === 2 ? ink(kids[1], false) : null;
      if (!a || !c) fail('量不到名字或固定尾巴的字（條上 ' + kids.length + ' 段）');
      else {
        const gap = Math.round((c.left - a.right) * 100) / 100;
        gaps.push(v.name + '＝' + gap + 'px');
        if (gap < 2) fail('名字與「正在遠端…」之間沒有空隙（量到 ' + gap + 'px）');
      }
    }
    if (b.scrollWidth > b.clientWidth + 1) fail('內容橫向溢出（scrollWidth ' + b.scrollWidth + ' > ' + b.clientWidth + '）');
  }
  // 額度列整條都是用量列：手機整條可按（升起抽屜）；視覺高度 32px，手機點得到的範圍要 ≥ 實測下限 35px（低於規範 40px，已知取捨）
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
      if (tap < TAP_MIN) bad.push('手機額度列點擊範圍只有 ' + tap + 'px，實測下限是 ' + TAP_MIN + 'px（規範是 ' + TAP_SPEC + 'px，已知低於規範；視覺高度仍是 ' + WANT + 'px）');
    }
  }
  // 排法（#3037）：順序壓縮、累積、進度條＋百分比，最後一欄貼右緣（「無用量資料」也是）。電腦只有帳號在左、後三欄一起靠右；手機從左排起、進度條吃剩下的。右緣量看得到的最後一個字
  const hadUsage = friend.usage, hadPct = friend.contextPct;
  friend.contextPct = 100;   // 最寬的百分比：比固定欄寬還寬，凸出右緣就會被下面的量測抓到
  for (const [name, usage] of [['無用量資料', null], ['有累積數字', { has: true, compact: 2, tokens: { total: 4680000 }, ageSec: 60, calc: 'idle' }]]) {
    friend.usage = usage; friend.contextPct = usage ? 100 : null; await settle();   // #2760：無用量＝什麼都沒供（含 contextPct），有供就畫
    const s = bar(), last = s.querySelector(usage ? '.usage-ctx > b' : '.usage-none');
    if (!last) { bad.push('額度列（' + name + '）：找不到最後一欄'); continue }
    const g = document.createRange(); g.selectNodeContents(last);
    const gap = s.getBoundingClientRect().right - parseFloat(getComputedStyle(s).paddingRight) - g.getBoundingClientRect().right;
    if (Math.abs(gap) > 1) bad.push('額度列（' + name + '）：最後一欄沒有貼齊右緣，' + (gap > 0 ? '右邊空了 ' : '凸出右緣 ') + Math.round(Math.abs(gap)) + 'px');
    if (!usage) continue;
    const row = s.querySelector('.usage-bar'), step = parseFloat(getComputedStyle(row).columnGap);
    const box = sel => { const e = row.querySelector(sel); return e ? e.getBoundingClientRect() : null };
    const acct = box('.usage-acct'), compact = box('.usage-compact'), tokens = box('.usage-tokens'), ctx = box('.usage-ctx');
    if (Math.abs((acct || compact).left - row.getBoundingClientRect().left) > 1) bad.push('額度列：最前面那欄沒有貼齊左緣');
    if (Math.abs(tokens.left - compact.right - step) > 1) bad.push('額度列：累積沒有接在壓縮後面');
    if (Math.abs(ctx.left - tokens.right - step) > 1) bad.push('額度列：進度條沒有接在累積後面');
    if (phone) continue;
    // 電腦：壓縮、累積兩欄跟著內容寬，欄尾不能空一塊（累積的數字元件會撐滿欄寬，所以量字本身）
    const digits = document.createRange(); digits.selectNodeContents(row.querySelector('.usage-tokens > b'));
    for (const [label, spare] of [['壓縮', compact.right - box('.usage-compact > b').right], ['累積', tokens.right - digits.getBoundingClientRect().right]]) {
      if (spare > 1) bad.push('額度列：電腦的' + label + '欄比內容寬，後面空了 ' + Math.round(spare) + 'px');
    }
    const meter = box('.usage-ctx .usage-meter').width;
    if (Math.abs(meter - 96) > 1) bad.push('額度列：電腦的進度條長度變了（' + Math.round(meter) + 'px）');
    // 百分比不能超出它那一格：超出多少看字型（有的字型只差不到 1px，右緣那條量不出來），所以另外量
    const out = box('.usage-ctx > b').right - ctx.right;
    if (out > 0.4) bad.push('額度列：百分比超出進度條那一格 ' + out.toFixed(2) + 'px');
  }
  friend.usage = hadUsage; friend.contextPct = hadPct; await settle();
  // 額度列關掉時不佔位
  const hadUsageBar = inst.props.usageBar;
  inst.props.usageBar = false; await settle();
  const off = bar(), offR = off.getBoundingClientRect();
  if (getComputedStyle(off).display !== 'none' || offR.height !== 0) bad.push('額度列關掉時應該整條不佔位（display:none），實際 display ' + getComputedStyle(off).display + '、高 ' + offR.height);
  inst.props.usageBar = hadUsageBar; await settle();
  await reset();
  if (bad.length) return { ok: false, why: bad.join('；') + '｜量到：' + rows.join('、') + (gaps.length ? '、名字與尾巴的間距：' + gaps.join('、') : '') };
  return { ok: true, why: rows.join('、') + (tapNote ? '、' + tapNote : '') + (gaps.length ? '、名字與尾巴的間距：' + gaps.join('、') : '') };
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
