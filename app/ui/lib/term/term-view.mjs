// 在畫面裡看夥伴的終端、打字（#597）。畫面內容由 Rust 端過濾過才送來；打字走 term_view_input（只有本機畫面這一個入口，
// Rust 端再檢查一次：開著的畫面、視窗在前景、窗格是 ASN 開的、授權），字一次一支送進窗格、不丟字。
// xterm.js 打包在 ui/vendor，要看時才載入。全程在本機，不連外。
import { viewHint } from '../partner/partner-notice.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'
import { installWideChars } from './term-width.mjs'
import { HISTORY_LINES, atBottom, createHistory, historyScrollTop, historyToWrite, scrollWantsHistory, wheelWantsHistory } from './term-history.mjs'
import { createLineSender } from './term-line.mjs'
import { attachTermCopy, copyNoteInto, clearTermSelection, drawUnlessSelecting, hasTermSelection } from './term-copy.mjs'
import { createFollow, followScrollTo, followTarget, latestVisible } from './term-follow.mjs'
/** 畫面上提示多久查一次 */
export const HINT_POLL_MS = 3_000
const { ref, watch, onMounted, onBeforeUnmount, nextTick } = globalThis.Vue ?? {}

const FRAME_EVENT = 'term-view-frame'
const CLOSED_EVENT = 'term-view-closed'
const INPUT_ERROR_EVENT = 'term-view-input-error'
const DEFAULT_COLS = 120
const DEFAULT_ROWS = 40

/** 停止跟隨時畫面右下角的提示字 */
export const TERM_VIEW_LATEST = '回到最新'
/** 一次貼上最多幾個字（再多請分段）：Rust 端上限是 256 KB，中文一字最多 3 位元組 */
export const PASTE_MAX_CHARS = 80000
// 只有在共用終端服務裡的夥伴才看得到這個畫面（#900），讀不到就是讀不到：不猜原因，真正的原因進 console
export const TERM_VIEW_LOST = '暫時讀不到這個畫面。'

/** 一幅畫面要寫給 xterm 的內容：清掉重畫，最後把游標放回窗格的位置。一次寫完，xterm 只會畫一次，不會閃 */
export function frameToWrite(frame) {
  const full = String(frame?.text ?? '').replace(/\r?\n/g, '\r\n')
  // #903：有捲動紀錄時，WezTerm 的 get-text 會比畫面多回最多 2 行（畫面上方的捲動紀錄），
  // 但游標列號是畫面內的列號。只留最後 rows 行，文字的第 N 行才會和 cursor_y 對上。
  // --escapes 的輸出是每列一個 \r\n，整份最後再多一個裸換行：先去掉這一個，再去掉最後一列的結尾，剩下的就是一列一個元素
  const rows = Number(frame?.meta?.rows)
  let body = full
  if (Number.isInteger(rows) && rows > 0) {
    const lines = full.replace(/(\r\n)$/, '').split('\r\n')
    // 最後多出來的那個元素是『整份結尾的裸換行』切出來的：純文字時是空字串，真的有顏色時會是殘留的重置序列（例如 `ESC[39m`），不是空字串。
    // 看不見的內容（空或只有顏色／字元集序列）就是這個假列；只在行數超過 rows 時才去掉，剛好 rows 行時不動
    if (lines.length > rows && lines[lines.length - 1].replace(/\x1b\[[0-9;:]*m|\x1b\(B/g, '') === '') lines.pop()
    // 去掉假列之後一律用處理過的 lines 重組（不能留著原文：原文結尾還帶著那個殘留序列，寫進 xterm 會多一個換行、多捲一列）
    body = (lines.length > rows ? lines.slice(-rows) : lines).join('\r\n')
  }
  body = body.replace(/(\r\n)+$/, '')
  const x = Math.max(0, Number(frame?.meta?.cursor_x) || 0)
  const y = Math.max(0, Number(frame?.meta?.cursor_y) || 0)
  return `\x1b[0m\x1b[H\x1b[2J${body}\x1b[0m\x1b[${y + 1};${x + 1}H`
}

/** 組完字之後多久內送出的那一筆還算輸入法組字的結果（毫秒） */
export const IME_RECENT_MS = 150

/**
 * 追蹤輸入法組字（#956 只用來記紀錄）。attach(textarea) 掛上 composition 事件；recent()＝組字中或剛組完。
 * now 可注入（測試）
 */
export function imeTracker(now = () => Date.now()) {
  let composing = false, endedAt = -Infinity
  return {
    attach(el) {
      if (!el?.addEventListener) return
      el.addEventListener('compositionstart', () => { composing = true })
      el.addEventListener('compositionend', () => { composing = false; endedAt = now() })
    },
    recent: () => composing || now() - endedAt <= IME_RECENT_MS,
  }
}

/** 貼上的字要不要先問：多行才問（一般終端的慣例），單行直接送 */
export function pasteNeedsConfirm(text) {
  return /[\r\n]/.test(String(text ?? '').replace(/[\r\n]+$/, ''))
}

/** 多行送出前的確認字：幾行、幾個字、送到哪位夥伴。本機、別台、電腦、手機都用這一句（#1378） */
export function pasteSummary(text, name = '') {
  const t = String(text ?? '')
  const lines = t.replace(/[\r\n]+$/, '').split(/\r\n|\r|\n/).length
  const who = String(name ?? '').trim()
  return `要送出 ${lines} 行、${[...t].length} 個字到${who ? `「${who}」` : '這位夥伴'}的終端嗎？`
}

/** 多行確認的兩顆鈕：本機和別台同字 */
export const PASTE_TEXT = { yes: '送出', no: '取消' }

// 貼上的按鍵：回 false 就是 xterm 不處理，瀏覽器照常貼上（走原本的貼上確認）；否則 xterm 會把 Ctrl+V 送成控制字元並擋掉貼上
export function termKeyHandler(e) {
  if (e.type !== 'keydown') return true
  const k = String(e.key || '').toLowerCase()
  if ((e.ctrlKey || e.metaKey) && !e.altKey && k === 'v') return false
  if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && k === 'insert') return false
  return true
}

/**
 * 一次觀看：開、收畫面、關。deps：
 *   open() → 觀看編號；close(編號)；hub（事件中心：subscribe(事件, fn) → 取消函式、ready() → Promise）；
 *   createTerm({ cols, rows }) → { resize, write, dispose }（可以是 Promise）；onLost(原因)；onPainted(一幅，選填)；
 *   sendInput(編號, 字, 是不是貼上)（選填，沒給就只看）；onInputError({ message, lost_bytes })（選填）
 */
export function createTermViewSession(deps) {
  let viewId = null, term = null, stopped = false, lastSeq = 0, size = null, chain = Promise.resolve()
  const unlisten = []
  const early = new Map()   // 開好之前就到的畫面：每個編號只留最新一幅
  const hist = createHistory()   // 往上看更早的內容（#904 B3）：平常 live，要到歷史後凍結重畫
  const now = () => (deps.now ? deps.now() : Date.now())

  const paint = async frame => {
    if (stopped || frame.seq <= lastSeq) return
    lastSeq = frame.seq
    const cols = Number(frame.meta?.cols) || DEFAULT_COLS, rows = Number(frame.meta?.rows) || DEFAULT_ROWS
    if (!term) {
      term = await deps.createTerm({ cols, rows })
      if (stopped) { term.dispose(); term = null; return }
      size = { cols, rows }
    }
    // 凍結（看歷史）時新的畫面幅只存起來，不寫進 xterm，閱讀時內容才不會被推走
    if (!hist.frame(frame)) return
    show(frame)
  }
  // 照這一幅的大小畫；使用者正在選字就先留著（#3113）
  const show = frame => drawUnlessSelecting(term, () => {
    const cols = Number(frame.meta?.cols) || DEFAULT_COLS, rows = Number(frame.meta?.rows) || DEFAULT_ROWS
    if (size.cols !== cols || size.rows !== rows) { term.resize(cols, rows); size = { cols, rows } }
    term.write(frameToWrite(frame))
    deps.onPainted?.(frame)
  })
  // 一幅一幅照順序畫；xterm 載入中到的畫面排在後面
  const enqueue = frame => {
    chain = chain.then(() => paint(frame)).catch(e => { console.info('[ASN] 終端畫面畫不出來', String(e?.message ?? e)); lost(String(e?.message ?? e)) })
  }
  // 向後端要一次歷史（只有 live 且不在冷卻才會真的要）。拿到有歷史的就凍結：xterm 拉高成「歷史＋畫面」列，通知畫面調整捲動位置
  const applyHistory = (token, payload) => {
    if (stopped || !term) return
    if (hasTermSelection(term)) { hist.release(); deps.onHistoryState?.('live'); return }   // 讀的途中選了字：不蓋掉畫面
    const m = payload?.meta ?? {}
    const cols = Number(m.cols) || size.cols, rows = Number(m.rows) || size.rows
    const plan = historyToWrite(payload?.text, { ...m, rows })
    if (!hist.loaded(token, plan.histCount, now())) { deps.onHistoryState?.(hist.state()); return }
    const cut = payload?.truncated === true   // 太大被後端截掉：畫面要講、記錄只記行數不記內容
    console.info(`[ASN] 往回看讀到 ${plan.histCount} 行歷史，${cut ? '太大、有截斷' : '沒有截斷'}`)
    term.resize(cols, plan.totalRows)
    size = { cols, rows: plan.totalRows }
    term.write(plan.data)
    deps.onHistoryState?.('frozen', { histCount: plan.histCount, totalRows: plan.totalRows, rows, cut })
  }
  const wantHistory = () => {
    if (stopped || viewId === null || !term || !deps.history) return false
    const token = hist.request(now())
    if (!token) return false
    deps.onHistoryState?.('loading')
    const id = viewId
    Promise.resolve().then(() => deps.history(id, HISTORY_LINES)).then(
      payload => { chain = chain.then(() => applyHistory(token, payload)).catch(e => console.info('[ASN] 歷史畫不出來', String(e?.message ?? e))) },
      e => { console.info('[ASN] 讀不到更早的內容', String(e?.message ?? e)); hist.failed(token, now()); deps.onHistoryState?.(hist.state()) },
    )
    return true
  }
  // 回到最新：解除凍結，xterm 恢復成窗格大小，用最新一幅重畫
  const backToBottom = () => {
    clearTermSelection(term)
    const was = hist.state()
    const f = hist.release()
    if (was !== 'live') deps.onHistoryState?.('live')
    if (!f || !term || stopped) return false
    show(f)
    return true
  }
  const lost = reason => {
    if (stopped) return
    stop()
    deps.onLost?.(reason)
  }
  // 打字：開好之前、關掉之後都不送。字一支一支照順序送；送不出去就回報，不假裝成功。
  // 排隊在這裡（一個接一個等前一個回來），順序不會亂；Rust 端還有自己的佇列與上限
  let inputChain = Promise.resolve()
  // 送不出去：畫面提示。指令丟錯的原文由呼叫出口記（60 秒一行），這裡不再記；沒人記的只有後台事件那條路（下面訂閱處，#3113）
  const inputFailed = e => deps.onInputError?.(e)
  const input = (data, paste = false, ime = false) => {
    if (stopped || viewId === null || !deps.sendInput || !data) return false
    const id = viewId
    inputChain = inputChain
      .then(() => (stopped ? null : deps.sendInput(id, data, !!paste, !!ime)))
      .catch(e => inputFailed({ message: String(e?.message ?? e), lost_bytes: 0 }))
    return true
  }
  // 下方輸入框送來的字（#1378）：和按鍵排同一條隊、照順序送，但要知道送出去了沒（沒送出就放回輸入框）→ Promise<boolean>
  const sendText = (data, paste = false) => {
    if (stopped || viewId === null || !deps.sendInput || !data) return Promise.resolve(false)
    const id = viewId
    const done = inputChain.then(() => (stopped ? false : Promise.resolve(deps.sendInput(id, data, !!paste, false)).then(() => true)))
    inputChain = done.catch(e => inputFailed({ message: String(e?.message ?? e), lost_bytes: 0 }))
    return done.catch(() => false)
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const u of unlisten) { try { u() } catch { /* 已經取消 */ } }
    unlisten.length = 0
    if (viewId !== null) Promise.resolve(deps.close(viewId)).catch(e => console.info('[ASN] 關閉觀看失敗', String(e?.message ?? e)))
    if (term) { term.dispose(); term = null }
  }
  const start = async () => {
    try {
      if (stopped) return
      // 事件走事件中心（#2038）：訂閱同步回傳取消函式，stop() 隨時能取消；底層監聽註冊完（ready）才 open，開好前到的畫面才接得住
      unlisten.push(deps.hub.subscribe(FRAME_EVENT, f => {
        if (viewId === null) early.set(f.view_id, f)
        else if (f.view_id === viewId) enqueue(f)
      }))
      unlisten.push(deps.hub.subscribe(INPUT_ERROR_EVENT, e => {
        if (viewId === null || e.view_id !== viewId) return
        const failed = { message: String(e.message ?? ''), lost_bytes: Number(e.lost_bytes) || 0 }
        console.info('[ASN] 終端送字沒有送出', failed.message, `（${failed.lost_bytes} 位元組）`)   // 只記原因與量，不記打的字
        inputFailed(failed)
      }))
      unlisten.push(deps.hub.subscribe(CLOSED_EVENT, c => {
        if (viewId === null) early.set(c.view_id, { closed: c.reason })
        else if (c.view_id === viewId) { console.info('[ASN] 終端畫面結束', c.reason); lost(c.reason) }
      }))
      await deps.hub.readyFor([FRAME_EVENT, INPUT_ERROR_EVENT, CLOSED_EVENT])   // 註冊失敗會丟錯，接到下面的 catch → lost（畫面上有提示，不是空畫面）
      if (stopped) return
      const id = await deps.open()
      if (stopped) { await deps.close(id); return }   // 開到一半就被關掉：不留著背景讀畫面
      viewId = id
      deps.onOpened?.(id)
      const first = early.get(id)
      early.clear()
      if (first?.closed) lost(first.closed)
      else if (first) enqueue(first)
    } catch (e) {
      console.info('[ASN] 開不了終端畫面', String(e?.message ?? e))
      lost(String(e?.message ?? e))
    }
  }
  return { start, stop, input, sendText, wantHistory, backToBottom, selecting: () => hasTermSelection(term), clearSelection: () => clearTermSelection(term), frozen: () => hist.frozen(), historyState: () => hist.state(), flushed: () => chain, inputFlushed: () => inputChain, viewId: () => viewId }
}

let xtermLoad = null
/** 第一次要看才載入 xterm.js 和它的樣式 */
export function loadXterm() {
  if (globalThis.Terminal) return Promise.resolve(globalThis.Terminal)
  xtermLoad ??= new Promise((resolve, reject) => {
    const css = document.createElement('link')
    css.rel = 'stylesheet'
    css.href = '../../vendor/xterm.css'
    document.head.appendChild(css)
    const s = document.createElement('script')
    s.src = '../../vendor/xterm.js'
    s.onload = () => (globalThis.Terminal ? resolve(globalThis.Terminal) : reject(new Error('xterm 沒有載入')))
    s.onerror = () => reject(new Error('xterm 載入失敗'))
    document.head.appendChild(s)
  }).catch(e => { xtermLoad = null; throw e })
  return xtermLoad
}

/** 給 xterm 的設定：收輸入（送去哪由 Rust 端檢查）、沒有捲動記錄（每幅都是整個畫面） */
export const xtermOptions = ({ cols, rows }) => ({
  cols, rows,
  disableStdin: false,
  scrollback: 0,
  cursorBlink: false,
  cursorInactiveStyle: 'block',   // 沒點進去的時候，不設就看不清楚游標在哪
  allowProposedApi: true,   // 只為了註冊自己的字寬表（term-width.mjs）；不載入任何會讀寫終端的外掛
  logLevel: 'off',
  fontSize: 13,
  fontFamily: '"Cascadia Mono", Consolas, "Microsoft JhengHei", monospace',
})

export const TermView = {
  name: 'TermView',
  props: {
    api: { type: Object, required: true },    // lib/core/tauri.mjs 的 termViewApi
    eventHub: { type: Object, required: true },   // 事件中心（#2038）：收畫面、收結束、打字失敗都走它
    id: { type: String, default: '' },        // 終端編號（ASN 開的 grok、agy）
    name: { type: String, default: '' },      // 夥伴視窗名（Claude）：只用在畫面上的提示
    partnerId: { type: String, default: '' },   // 夥伴代號：沒給終端編號時照它開畫面
    active: { type: Boolean, default: true },   // 看不到時不讀窗格
    keep: { type: Boolean, default: false },    // 電腦版：離開分頁時畫面與連線都留著（不停止、不關閉），切回來重畫一次；沒有時間上限（本機沒有對方的紅條、不用同意）
  },
  // unsent：下方輸入框送來的那句沒送進去（多行按了取消、送失敗、畫面沒開著），交還給外層放回輸入框
  // used：本人在終端上打了字、貼上或點了它（外層切回分頁時只有用過終端才把鍵盤交回來，asn#3005）
  emits: ['unsent', 'used'],
  setup(props, { emit }) {
    const host = ref(null), lostText = ref(''), inputError = ref(''), pendingPaste = ref(''), pasteNote = ref(''), askHint = ref(''), behind = ref(false), histLoading = ref(false), histCut = ref(false), histTop = ref(false)
    // 夥伴停在要你回答的地方：本機的同意框這時不跳，改在畫面上方提示
    let hintTimer = 0
    const refreshHint = async () => {
      if (!props.name || !props.api.notices || !props.active) { askHint.value = ''; return }
      try { askHint.value = viewHint(await props.api.notices(), props.name) } catch { askHint.value = '' }
    }
    onMounted(() => { void refreshHint(); hintTimer = setInterval(() => void refreshHint(), HINT_POLL_MS) })
    onBeforeUnmount(() => clearInterval(hintTimer))
    let xtermRef = null
    let session = null, follow = createFollow(), lastRow = 0, lastRows = DEFAULT_ROWS
    // 窗格比區塊高時，游標（輸入框、權限框）常在下面：跟著捲，使用者往上看時不打擾
    const target = () => {
      const el = host.value, screen = el?.querySelector('.xterm-screen')
      if (!screen) return 0
      return followTarget({ cursorRow: lastRow, rowHeight: screen.clientHeight / lastRows, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight })
    }
    const followCursor = frame => {
      if (session?.frozen()) return   // 看歷史時不動捲動位置
      lastRow = Math.max(0, Number(frame?.meta?.cursor_y) || 0)
      lastRows = Number(frame?.meta?.rows) || DEFAULT_ROWS
      const t = followScrollTo({ following: follow.following(), current: host.value.scrollTop, target: target() })
      if (t === null) return
      follow.place(t)
      host.value.scrollTop = t
    }
    const maxTop = () => Math.max(0, host.value.scrollHeight - host.value.clientHeight)
    const refreshBehind = () => { behind.value = latestVisible(follow.following(), !!session?.frozen()) }
    const toBottom = () => {
      const top = maxTop()
      follow.resume(top)
      host.value.scrollTop = top
    }
    // 回到最新：解除凍結（xterm 縮回窗格大小、用最新一幅重畫），外層捲到最底、恢復跟隨。縮回後高度要等下一個畫面才準，補捲一次
    const resumeLive = () => {
      session?.backToBottom()
      toBottom()
      refreshBehind()
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { if (host.value && !session?.frozen()) { toBottom(); refreshBehind() } })
    }
    // 「只顯示最近的一部分」那句只在捲到已載入內容的最上面時出現，平常看歷史不蓋字
    const markTop = () => { histTop.value = host.value.scrollTop <= 2 }
    const onScroll = () => {
      const el = host.value, max = maxTop()
      markTop()
      const mine = follow.onScroll(el.scrollTop, max)
      if (session?.frozen()) { if (!mine && atBottom(el.scrollTop, max) && !session.selecting()) resumeLive(); else refreshBehind(); return }
      if (scrollWantsHistory({ scrollTop: el.scrollTop, max, mine })) session?.wantHistory()
      refreshBehind()
    }
    // 滾輪往上、而且已在最頂（含內容沒超過容器、本來就捲不動）：想看更舊的
    const onPullUp = ev => { if (wheelWantsHistory({ deltaY: ev.deltaY, scrollTop: host.value.scrollTop })) session?.wantHistory() }
    const jumpLatest = () => { resumeLive(); behind.value = false }
    // 打字就回到最新（asn#3005，和一般終端一樣）：停在舊內容時鍵有送出、畫面卻不動，看起來像沒反應。
    // 歷史還在讀的也算：不然送完鍵歷史才到，畫面又凍住
    const catchUp = () => { session?.clearSelection(); if (latestVisible(follow.following(), !!session?.frozen()) || session?.historyState() === 'loading') jumpLatest() }
    // 歷史狀態變了：載入中顯示小字；凍結後保持使用者看到的位置不跳（原本的畫面部分留在原處，歷史出現在上方）
    let snap = { max: 0, rowHeight: 0 }   // 去要歷史那一刻的外層可捲高度與列高：xterm 拉高之後這兩個值就變了
    const onHistoryState = (state, info) => {
      histLoading.value = state === 'loading'
      histCut.value = state === 'frozen' && !!info?.cut
      histTop.value = false   // 捲動位置排好之後才知道在不在最上面
      if (state === 'loading' && host.value) {
        const screen = host.value.querySelector('.xterm-screen')
        snap = { max: maxTop(), rowHeight: screen ? screen.clientHeight / lastRows : 0 }
      }
      if (state !== 'frozen' || !host.value) return
      const oldTop = host.value.scrollTop
      const apply = () => {
        if (!host.value || !session?.frozen()) return
        const top = historyScrollTop({ oldTop, oldMax: snap.max, histCount: info.histCount, rowHeight: snap.rowHeight, newMax: maxTop() })
        follow.place(top)
        host.value.scrollTop = top
        markTop()   // 位置沒變就不會有捲動事件
      }
      refreshBehind()
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(apply))
      else apply()
    }
    const stop = () => { if (session) { session.stop(); session = null } xtermRef = null; const left = lines.takeLeft(); pendingPaste.value = ''; if (left) emit('unsent', left) }
    const typed = (data, paste = false, ime = false) => {
      if (!session || !data) return
      inputError.value = ''
      emit('used')
      catchUp()
      session.input(data, paste, ime)
    }
    // 輸入法組字（#956）：組字中、或剛組完的那一筆標成 ime，只用來記紀錄（Rust 端只記數量，不記內容）
    const ime = imeTracker()
    // 貼上一律由這裡接手（不讓 xterm 自己處理，它不知道窗格裡的程式有沒有開 bracketed paste）：
    // 單行直接送，多行先問；太長請分段
    const onPaste = ev => {
      const text = ev.clipboardData?.getData('text') ?? ''
      ev.preventDefault()
      ev.stopPropagation()
      if (!text) return
      lines.yieldAsk()   // 輸入框那句還在等確認時又貼上別段：那句交還給輸入框
      if ([...text].length > PASTE_MAX_CHARS) { inputError.value = '一次貼太多了，請分段貼上。'; return }
      if (pasteNeedsConfirm(text)) { pendingPaste.value = text; pasteNote.value = pasteSummary(text, props.name); return }
      typed(text, true)
    }
    // 下方輸入框送來的一整句（#1378）：和看別台同一套（term-line.mjs）——打進去再按 Enter、多行先問（用貼上的確認列）、沒送出就交還。
    // 本機不用等誰同意：畫面開著就送；沒開著（還在開、已斷線）直接交還
    const lineAsk = {
      get value() { return pendingPaste.value || null },
      set value(t) { pendingPaste.value = t || ''; if (t) pasteNote.value = pasteSummary(t, props.name) },
    }
    const lines = createLineSender({
      send: (data, paste) => { inputError.value = ''; if (!session) return Promise.resolve(false); catchUp(); return session.sendText(data, paste) },
      askPaste: lineAsk, emit,
    })
    const sendLine = text => {
      if (!session || session.viewId() === null) { const t = String(text ?? ''); if (t.trim()) emit('unsent', t); return }
      lines.sendLine(text)
    }
    const confirmPaste = () => { if (!lines.answer(true)) { const t = pendingPaste.value; pendingPaste.value = ''; typed(t, true) } xtermRef?.focus() }
    const cancelPaste = () => { if (!lines.answer(false)) pendingPaste.value = ''; xtermRef?.focus() }
    const focusTerm = () => { if (!xtermRef) return false; xtermRef.focus(); return true }
    const onScreenClick = () => { emit('used'); focusTerm() }
    // 自動交鍵盤（不是本人點的，asn#3005）：有框或選單開著不搶。交過來之後、本人還沒按新的一下之前，
    // 按住不放重複出來的 Enter 不送（多半是按「終端」那一下還沒放開，停在權限框時會直接選下去）
    let heldOver = false
    const takeFocus = () => {
      if ([...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"]')].some(el => el.getClientRects().length > 0)) return false
      heldOver = true
      return focusTerm()
    }
    // 掛在終端外層的捕獲階段：比 xterm 先收到，擋下的鍵到不了它
    const onKeyDown = e => {
      if (heldOver && e.repeat && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); return }
      heldOver = false
    }
    // 電腦版 keep：分頁不在畫面上就請後台暫停讀取窗格。舊版後台沒有這個指令：呼叫失敗就吞掉，畫面照常（只是後台照舊一直讀）
    let hidden = false, pauseWarned = false
    const sendPause = (viewId, paused) => {
      if (!props.api.pause || viewId === null || viewId === undefined) return
      let r
      try { r = props.api.pause(viewId, paused) } catch (e) { r = Promise.reject(e) }
      Promise.resolve(r).catch(e => { if (!pauseWarned) { pauseWarned = true; console.info('[ASN] 暫停讀取終端畫面沒有成功（舊版後台沒有這個指令時正常）', String(e?.message ?? e)) } })
    }
    const start = () => {
      stop()
      hidden = props.keep && !props.active
      lostText.value = ''
      follow = createFollow()
      behind.value = false
      histLoading.value = histCut.value = false
      const target = props.id ? { id: props.id } : { partnerId: props.partnerId }
      session = createTermViewSession({
        open: () => props.api.open(target),
        close: viewId => props.api.close(viewId),
        hub: props.eventHub,
        sendInput: props.api.input ? (viewId, data, paste, imeFlag) => props.api.input(viewId, data, paste, imeFlag) : undefined,
        onInputError: e => { inputError.value = e.lost_bytes ? `${plainMessage(e)}（有 ${e.lost_bytes} 位元組沒送出）` : plainMessage(e) },
        createTerm: async size => {
          const Terminal = await loadXterm()
          await nextTick()
          const t = new Terminal(xtermOptions(size))
          installWideChars(t)
          // 沒有捲動記錄時，xterm 會把滾輪換成方向鍵送給程式、還攔下事件，外層就捲不動。滾輪一律交給外層
          t.attachCustomWheelEventHandler(() => false)
          // 有選取時的複製鍵由 term-copy 接；貼上鍵不讓 xterm 吃掉，交給瀏覽器貼上
          attachTermCopy(t, { base: termKeyHandler, onNote: copyNoteInto(inputError) })
          t.open(host.value)
          // 打字：xterm 給的按鍵序列原樣送；Rust 端再檢查一次（不是按鍵的序列、不在前景、沒開著都不送）
          ime.attach(t.textarea)
          t.onData(d => typed(d, false, ime.recent()))
          xtermRef = t
          // 畫面出來就把鍵盤交給終端（asn#3005）：按「終端」那一下焦點還停在那顆鈕上，方向鍵到不了終端。
          // 人這時已經在別的輸入框打字：不搶（框與選單開著的情況在 takeFocus 裡擋）
          if (props.active && !document.activeElement?.closest?.('input, textarea, select, [contenteditable="true"]')) takeFocus()
          return t
        },
        onLost: () => { session = null; xtermRef = null; histCut.value = false; lostText.value = TERM_VIEW_LOST },   // 斷掉的終端已經收掉，不能再把鍵盤交給它
        onPainted: followCursor,
        onOpened: id => { if (hidden) sendPause(id, true) },
        history: props.api.history ? (viewId, lines) => props.api.history(viewId, lines) : undefined,
        onHistoryState,
      })
      void session.start()
    }
    // keep：只有換了窗格才重開，分頁在不在畫面上不影響連線
    watch(() => [props.keep ? true : props.active, props.id, props.partnerId].join('\n'), () => { if (props.keep || props.active) start(); else stop() })
    // 切回來：隱藏期間沒有版面，重畫一次並照跟隨的設定把游標那一列捲到看得到
    const refit = () => nextTick(() => {
      const t = xtermRef
      if (!t || !host.value) return
      t.refresh?.(0, Math.max(0, (t.rows || 1) - 1))
      const to = followScrollTo({ following: follow.following(), current: host.value.scrollTop, target: target() })
      if (to !== null) { follow.place(to); host.value.scrollTop = to }
    })
    // keep：離開分頁先請後台暫停讀取；切回來先重畫（refit），再請後台恢復（後台恢復時會補推最新的一幅）
    watch(() => props.active, a => {
      if (!props.keep) return
      if (!a) { hidden = true; sendPause(session?.viewId(), true); return }
      hidden = false
      refit().then(() => { if (props.active && !hidden) sendPause(session?.viewId(), false) })
    })
    onMounted(() => { if (props.active || props.keep) start() })
    onBeforeUnmount(stop)
    return { askHint, host, lostText, inputError, pendingPaste, pasteNote, onScroll, onPaste, confirmPaste, cancelPaste, sendLine, focusTerm, takeFocus, onScreenClick, onKeyDown, retry: start, behind, histLoading, histCut, histTop, jumpLatest, onPullUp, TERM_VIEW_LATEST, PASTE_TEXT }
  },
  template: `
<div class="term-view">
  <p class="term-view-ask" v-if="askHint" role="status">{{ askHint }}</p>
  <div class="term-view-screen" data-toast-anchor="chat" data-toast-edge="top" ref="host" aria-label="終端畫面" @scroll.passive="onScroll" @wheel.passive="onPullUp" @click="onScreenClick" @paste.capture="onPaste" @keydown.capture="onKeyDown"></div>
  <p class="term-view-loading" v-if="histLoading" role="status">讀取更早的內容…</p>
  <p class="term-view-loading" style="background:#222" v-if="histCut && histTop" role="status">內容太多，只顯示最近的一部分</p>
  <button class="aero-btn term-view-latest" type="button" v-if="behind" @click="jumpLatest">{{ TERM_VIEW_LATEST }}</button>
  <p class="term-view-paste" v-if="pendingPaste" role="alert">{{ pasteNote }}<button class="aero-btn" type="button" @click="confirmPaste">{{ PASTE_TEXT.yes }}</button><button class="aero-btn" type="button" @click="cancelPaste">{{ PASTE_TEXT.no }}</button></p>
  <p class="term-view-lost" v-if="inputError" role="status">{{ inputError }}</p>
  <p class="term-view-lost" v-if="lostText" role="status">{{ lostText }}<button class="aero-btn" type="button" @click="retry">重試</button></p>
</div>`,
}
