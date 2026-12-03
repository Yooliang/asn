// 對話區元件：分開模式的對話視窗（chat.html）與整合模式右邊的分頁內容（list.html）共用同一份版面。
// 只顯示、只發事件（send／nudge／toggle-dp），不碰網路與 Tauri；信件內文與名稱一律先跳脫才進 v-html（訊息內文走 markdown.mjs，自帶跳脫與白名單淨化）。
import { openLink } from './tauri.mjs'
import { plainMessage } from './plain-errors.mjs'
import { renderMarkdown, handleLinkClick } from './markdown.mjs'
import { EMO, emo, fmt, fmtDate, initial, plain } from './text.mjs'
import { SEND_LABEL, SEND_LABEL_TERM, composeHintTitle, composePlaceholder, composeRemoteHint, composeTermHint } from './compose.mjs'
import { foldBarArrow, SIDE_FOLD_LOCK_TIP, hasSideCol, isCollapsed, msgLayout, paneClasses, sideOf } from './merge.mjs'
import { autoAvatarDataUrl } from './avatar.mjs'
import { AsnAvatar } from './avatar-badge.mjs'
import { UI_KIT } from './ui-kit.mjs'
import { QUOTE_PREFIX, composeReply, findQuoted, replyTarget, splitQuote } from './reply-quote.mjs'
import { MENTION_MORE_HINT, applyMention, markMentions, mentionOptions, mentionQuery } from './mention.mjs'
import { FILE_ACCEPT, expiryMs, formatBytes, photoExpired, photoTitle, queueStepText, queueSummary, sendInOrder, shownPhotos } from './photo.mjs'
import { attachmentFromFile, imageFromBlob } from './photo-canvas.mjs'
import { createZoom, zoomStyle } from './photo-zoom.mjs'
import { actionItems, actsMode, autoFetchOk, bigButtonText, createFetchQueue, gridCell, inlineBox, inlineState, remainText, useGrid } from './photo-inline.mjs'
import { AttActions } from './att-actions.mjs'
import { AttPhoto } from './att-photo.mjs'
import { fetchLogLine, keyDir, locate, navState, photoSeq, stepIndex, stepLogLine, swipeDir } from './photo-nav.mjs'
import { Annotator } from './annotator.mjs'
import { ActionBar, canOfferConsole, groupMenuItems, opsMenuItems, sameFriend } from './actionbar.mjs'
import { TermView } from './term-view.mjs'
import { RemoteView, REMOTE_LABEL, REMOTE_TIP, askRemote, remoteEntry } from './term-remote.mjs'
import { GRACE_AGAIN_LABEL, TYPING_ENDED_TEXT, createGrace } from './term-grace.mjs'
import { RemoteInput, INPUT_LABEL, INPUT_TIP, INPUT_TEXT } from './term-remote-input.mjs'
import { TERM_KEYS, KEYS_TEXT, joinWrapped, findLoginUrls } from './term-keys.mjs'
import { confirmKindOf, confirmNoteOf } from './confirm-kind.mjs'
import { STUCK_POLL_MS, TERM_BTN_MSG, createWaitPoll, TERM_BTN_TERM, askTermService, mTermToggle, nextTermState, restoreTop, scrollMemo, stuckCodeOf, stuckNote, termBaseOk, termEntry } from './term-entry.mjs'
import { headerPsm } from './tasks.mjs'
import { CallView } from './call-view.mjs'
import { ConfirmCards } from './group-sheet.mjs'
import { readLabel, readTitle } from './mobile-rooms.mjs'
import { canCallPartner } from './mobile-call.mjs'
import { CALL_END_NOTE, splitCallEnd } from './call-end.mjs'
import { dupCloseLabel, dupCloseText, shownMine, splitDupMark } from './dup-windows.mjs'
import { DICT_PHASE_TEXT, DICT_TIP, appendDictation } from './mobile-dictation.mjs'
import { isVoiceMsg } from './voice-mark.mjs'
import { shotFileName } from './shot.mjs'
import { buildNameHints } from './stt-text.mjs'
import { statusTip, tierOf } from './sent-status.mjs'
import { isAsnWindow, showsWaiting } from './roster.mjs'
import { isBackgroundPartner } from './partner-ops.mjs'
import { noticeDevOf } from './notice.mjs'
import { loginNote, warnKind } from './head-tone.mjs'
import { DISPLAY_ONLY_TAG, displayOnlyHint, isDisplayOnly, remoteComposeOn } from './display-only.mjs'
import { AWAITING_NOTE, AWAITING_NOTE_NO_TERM } from './awaiting.mjs'
import { keepScroll, olderNote, rearmed, wantsOlder } from './scrollback.mjs'
import { clockLabel, composeFieldHeight, lineRows, sentStateText } from './line-chat.mjs'
import { MEMBER_NOT_FRIEND } from './groups.mjs'
import { githubUrl, linkRefs, parseRepo, refOf, refRange, refTip } from './msg-ref.mjs'
import { STATUS_LABEL } from './partner-status.mjs'

const { ref, computed, watch, nextTick, onMounted, onBeforeUnmount, onUpdated, reactive } = Vue
// 看過的大圖：同一個畫面裡再點同一張不必再跨到 Rust（#1493）。登入、登出時清掉（photo.mjs）
const recentShown = shownPhotos
const STATUS = STATUS_LABEL   // 狀態字來自 partner-status.mjs 的唯一對照表

export const ChatPane = {
  name: 'ChatPane',
  components: { ...UI_KIT, Annotator, ActionBar, CallView, ConfirmCards, AsnAvatar, TermView, RemoteView, RemoteInput, AttActions, AttPhoto },
  props: {
    phone: { type: Boolean, default: false },      // 手機：對話裡的圖片自動下載的大小門檻較小（1.5 MB，電腦 3 MB）、圖框較小、動作列多「分享」（#1911）
    friend: { type: Object, default: null },
    me: { type: Object, default: () => ({ nick: '我', status: 'online' }) },
    eventHub: { type: Object, default: null },     // 事件中心（#2038）：傳給終端三個元件（TermView、RemoteView、RemoteInput）；沒有終端的畫面不用給
    friendAv: { type: String, default: '' },       // 大頭貼圖片網址（自動產生或設備上傳）
    meAv: { type: String, default: '' },
    log: { type: Array, default: () => [] },
    dpMode: { type: String, default: 'left' },     // 頭像模式：left／right＝側欄；inline＝頭像在每則訊息旁
    toolbar: { type: String, default: 'top' },     // 工具列位置：top（輸入框上方）／bottom（輸入框下方）
    bubble: { type: String, default: 'none' },     // 文字底色：none／color／auto
    dpLocked: { type: Boolean, default: false },     // 窗太窄被自動收起：展開鈕反灰
    dpCollapsed: { type: Boolean, default: false },  // 側欄收合（只對 left／right 有意義）
    active: { type: Boolean, default: true },      // 整合模式下只有目前分頁是 true；變成 true 時捲到底並聚焦輸入框
    camera: { type: Boolean, default: false },     // 手機：輸入列放相機鈕（#1490），按了直接開系統相機拍照傳出；電腦不放
    winMode: { type: String, default: 'split' },   // split｜merged：整合模式用較短的輸入提示
    photoApi: { type: Object, default: null },     // photoApi.fetch 回 {data_url}、photoApi.save 回路徑：放大看與另存（Rust 端，金鑰不在前端）；沒給就不能放大
    shotApi: { type: Object, default: null },      // 截圖（lib/tauri.mjs 的 shotApi）；沒給或這個系統不支援就沒有截圖鈕
    noBar: { type: Boolean, default: false },
    // 看別台終端的「在畫面上」：手機把 active 固定給 false（不搶焦點），另外用這個告訴元件對話分頁正開著；沒給就跟 active 一樣
    viewActive: { type: Boolean, default: null },      // 手機對話頁：上方不放功能列（管理項目在手機頁自己的「⋯」），個人訊息也不拿掉「背景工作 N 件」
    agentApi: { type: Object, default: null },     // 上方功能列用（lib/tauri.mjs 的 transport）；沒給就沒有功能列
    termViewApi: { type: Object, default: null },
    remoteInputApi: { type: Object, default: null },  // 在別台夥伴的畫面打字（lib/tauri.mjs 的 remoteInputApi，0.2.10）；只有電腦版會給
    remoteViewApi: { type: Object, default: null },   // 看別台電腦上夥伴的畫面（lib/tauri.mjs 的 remoteViewApi）；只有電腦版會給   // 在畫面裡看終端（lib/tauri.mjs 的 termViewApi）；只有電腦版會給
    selfNode: { type: String, default: '' },       // 這台設備的節點代號（只拿來判斷是不是本機的視窗，不顯示）
    voice: { type: Object, default: null },        // 語音功能（lib/voice-ui.mjs 的 createVoiceUi）；沒給就沒有念出訊息與麥克風
    speakApi: { type: Object, default: null },     // 手機的念出訊息（lib/mobile-speak.mjs 的 createMobileSpeaker）：只管喇叭鈕，不帶麥克風；電腦不給，用 voice
    hideBusyWarn: { type: Boolean, default: false },  // 手機版：對方忙碌時不顯示黃色說明條（標題列已改黃底）
    callApi: { type: Object, default: null },      // 手機版的通話（lib/mobile-call.mjs 的 createMobileCall 工廠，另帶 phaseText）；電腦版不給，通話走 voice.newCall
    dictApi: { type: Object, default: null },     // 手機版的語音輸入（{ newDictation({ hints, onText }) }，工廠見 lib/mobile-dictation.mjs）；沒給或這支手機沒有語音辨識服務就沒有語音輸入鈕
    loadOlder: { type: Function, default: null },
    hintNames: { type: Array, default: () => [] },  // 名單上的夥伴（給語音辨識偏向名字用，選填）；通話對象自己一定會帶
    enterSends: { type: Boolean, default: true },  // Enter 直接送出（電腦預設）；手機的軟鍵盤 Enter 是換行，傳送靠按鈕
    roomCards: { type: Array, default: () => [] },  // 群組：待主持人確認的請求卡片（lib/groups.mjs 的 confirmCards）；非群組不用
    groupMenu: { type: Boolean, default: false },   // 電腦版：對話上方大按鈕區的「群組」（邀請、輸入邀請碼、加 AI、成員與設定）與一對一「管理」裡的邀請；手機版有自己的「⋯」，不開這個
    skin: { type: String, default: '' },           // 外觀（lib/skin.mjs）：只有 line 才多輸出 LINE 版面要的節點；其他外觀的畫面一個節點都不變
    showBack: { type: Boolean, default: false },   // LINE 外觀標題列的「返回」（只在窄視窗單窗格時由名單視窗給 true）
    openMember: { type: Function, default: null },   // 群組：點成員（發言者的名字、頭像、「N 人離線」名單）跳到跟他的一對一（#1515）；回 false＝不在夥伴名單裡
    piModelsFor: { type: Function, default: null },   // 電腦版名單視窗：別台電腦的 pi 模型清單（給大按鈕「切換模型」用，和名單右鍵同一份）
    opNote: { type: Object, default: null },   // 手機：目前這位夥伴的操作進度或結果（runBanner 的結果）；進行中取代最下面那條「上次接收訊息」（#2177）。電腦版由功能列自己回報，不用給
  },
  emits: ['send', 'nudge', 'toggle-dp', 'attach', 'call-state', 'group-decide', 'group-menu', 'remote-started', 'remote-ended', 'back', 'op-hold', 'op-release', 'viewer'],
  setup(props, { emit }) {
    const draft = ref(''), pickerOpen = ref(false), nudgeCooling = ref(false)
    // 現代外觀：輸入框的「＋」展開上方工具列（復古 Aero 下沒有這個選單）；點了裡面的工具就收起來（表情符號例外：它要接著選）
    const plusOpen = ref(false)
    function onToolbarClick(ev) {
      const b = ev.target && ev.target.closest && ev.target.closest('.tool')
      if (b && !b.closest('.tool-group')) plusOpen.value = false
    }
    // 點「＋」選單以外的任何地方就收起來；只在選單開著時才掛一個監聽，關了、換掉、元件卸載都會移除（不疊加）
    function onOutsidePress(ev) {
      const main = composeEl.value && composeEl.value.closest('.compose-main'), t = ev.target
      if (main && t && t.closest && main.contains(t) && (t.closest('.mc-plus') || t.closest('.toolbar'))) return
      plusOpen.value = false
    }
    watch(plusOpen, on => {
      document.removeEventListener('pointerdown', onOutsidePress, true)
      if (on) document.addEventListener('pointerdown', onOutsidePress, true)
    })
    onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutsidePress, true))
    const replying = ref(null)   // 正在回覆的那一則：{ author, excerpt, seq, index, mention }
    const msgsEl = ref(null), composeEl = ref(null)
    // 夥伴操作的進度與結果（#2177）：直接顯示在最下面那條狀態列（取代「上次接收訊息」），不另外多一條。
    // 電腦版由功能列回報（barNote，記著是哪位夥伴的，換對象就不認）；手機由 opNote 給
    const barNote = ref(null)
    const onOpNote = n => { barNote.value = n }
    const opLine = computed(() => {
      if (props.opNote) return props.opNote
      const n = barNote.value
      return n && n.friendId === props.friend?.id ? n.b : null
    })
    const opHold = () => { if (props.opNote) emit('op-hold'); else barNote.value?.hold?.() }
    const opRelease = () => { if (props.opNote) emit('op-release'); else barNote.value?.release?.() }
    // 指標事件：滑鼠進出、觸控／手寫筆按下放開都走同一組（觸控螢幕的電腦可能只有模擬的 mouseenter、沒有 mouseleave）；
    // 滑鼠按下放開不動倒數（滑鼠還停在列上）。
    const opPressHold = e => { if (e?.pointerType !== 'mouse') opHold() }
    const opPressRelease = e => { if (e?.pointerType !== 'mouse') opRelease() }
    // 最下面那條狀態列的優先順序（#2177）：需要使用者看到或動手的提示（危險、語音、要不要重試等帶按鈕或 ask／warn 的遠端提示、另存完成的「開啟資料夾」）
    // 一律排在進度前面；進度只取代純資訊的行（資訊級遠端狀態、跳轉提示、等回信、上次接收訊息）。被前面的提示蓋住時，進度字附在後面，不讓成功的倒數在看不到時跑完
    const barFirst = computed(() => { const r = remoteBar.value; return !!r && r.level !== 'danger' && (r.level === 'ask' || r.level === 'warn' || !!r.restartable || !!r.stoppable) })
    const opShown = computed(() => !!opLine.value && !(remoteBar.value && remoteBar.value.level === 'danger') && !voiceNote.value && !barFirst.value && !(photoMsg.value && savedHere.value))
    const barClass = computed(() => (opShown.value ? ['typing-op', 'is-' + opLine.value.phase] : remoteBar.value ? ['typing-remote', 'typing-' + remoteBar.value.level] : []))
    const isRoom = computed(() => props.friend?.room === true)
    const opsItems = computed(() => (props.groupMenu ? opsMenuItems(props.friend) : []))   // 大按鈕區「管理」選單裡的邀請（一對一）
    const groupItems = computed(() => (props.groupMenu ? groupMenuItems(props.friend) : []))   // 群組對話的「群組」按鈕選單
    const pickMenu = op => emit('group-menu', op)
    const isAsn = computed(() => isAsnWindow(props.friend))
    // 終端（#900／#901／#902）：這台電腦上、在共用終端服務裡的夥伴才有入口（上面那排第 2 格「終端」）；
    // 更新前開的舊夥伴照舊是前台／後台，下面常駐一行小字請本人重新開一次。打開時終端占滿訊息區，輸入框留著
    // 例外（#1632）：讀畫面看到它卡在「信任資料夾／略過權限同意」的夥伴還沒有 session 檔、名單上是離線，也要給「終端」入口，讓本人自己在 Claude 的畫面上選
    const stuckCode = ref('')
    const termBase = computed(() => termBaseOk({ hasApi: !!props.termViewApi, canOffer: canOfferConsole(props.friend, props.selfNode), status: props.friend?.status, stuck: stuckCode.value }))
    const termViewName = computed(() => props.friend?.awaitName || props.friend?.agent || props.friend?.nick || '')   // 畫面上寫的夥伴名；視窗開著、還沒進到對話的夥伴（#1635）名單條目名字不是視窗名，用夥伴名
    const termPartnerId = computed(() => props.friend?.partnerId || '')   // 本機看畫面認人用名單帶的夥伴代號；名單沒帶代號的條目看不到畫面
    const termInService = ref(null)   // 'ok'／'waiting'／'gone'／null（還沒查或查不到）
    const termEntryView = computed(() => termEntry(termBase.value, termInService.value))
    const canTermView = computed(() => termEntryView.value.term)
    const stuckNoteText = computed(() => (props.friend?.awaiting === true ? (canTermView.value ? AWAITING_NOTE : AWAITING_NOTE_NO_TERM) : props.friend?.status === 'offline' ? stuckNote(stuckCode.value, canTermView.value) : ''))
    async function probeStuck() {
      const f = props.friend
      if (!props.termViewApi?.notices || !f || f.status !== 'offline' || !canOfferConsole(f, props.selfNode)) { stuckCode.value = ''; return }
      if (!props.active) return
      try {
        const code = stuckCodeOf(await props.termViewApi.notices(), termViewName.value)
        if (!sameFriend(props.friend, f)) return
        stuckCode.value = code
        if (code && termInService.value !== 'ok') void probeTerm()   // 電腦端認到這扇卡住的視窗可能比提醒晚：還沒接上就再問一次
      } catch { if (sameFriend(props.friend, f)) stuckCode.value = '' }   // 舊版後端沒有這個命令：照舊不放
    }
    // 計時器與第一次查詢放在掛上之後：伺服器端渲染（測試）不跑 onMounted／onBeforeUnmount，放在 setup 會留下永不清除的計時器
    let stuckTimer = 0
    onMounted(() => { void probeStuck(); stuckTimer = setInterval(() => void probeStuck(), STUCK_POLL_MS) })
    onBeforeUnmount(() => clearInterval(stuckTimer))
    watch(() => [props.friend?.id, props.friend?.status, props.active].join('\n'), () => void probeStuck())
    const termViewOn = ref(false)
    const termShown = computed(() => termViewOn.value && canTermView.value)
    async function probeTerm() {
      const f = props.friend
      if (!termBase.value) { termInService.value = null; return }
      if (!props.active) return
      const r = await askTermService(props.termViewApi, termPartnerId.value)
      if (sameFriend(props.friend, f)) termInService.value = nextTermState(termInService.value, r)
    }
    // 暫時接不回時定期重問：背景接回後，終端那格自己亮起來（變 ok／gone、切換夥伴、離開畫面都會停掉計時器）
    const waitPoll = createWaitPoll({ probe: () => probeTerm() })
    watch(() => [termInService.value, props.active, props.friend?.id].join('\n'), () => waitPoll.sync(termInService.value === 'waiting' && props.active === true), { immediate: true })
    onBeforeUnmount(() => waitPoll.stop())
    // 看別台電腦上的夥伴（#597）：那台在本人帳號底下、這台能發起才有入口，同樣放在第 2 格
    const remoteAvail = ref(null)
    // 背景夥伴（內建通道的 Gemini、Grok）沒有終端畫面：看畫面入口、打字列、「送進終端」都不給（#2354）
    const canRemote = computed(() => !canTermView.value && !isBackgroundPartner(props.friend) && remoteEntry({ api: props.remoteViewApi, friend: props.friend, selfNode: props.selfNode, avail: remoteAvail.value }))
    const remoteOn = ref(false)
    const remoteShown = computed(() => remoteOn.value && canRemote.value)
    // 打字（0.2.10）：在看畫面時才有，按了換成可以打字的畫面；關掉看畫面就一起收掉
    const remoteTyping = ref(false)
    // 電腦版看／打字別台畫面的狀態：放在視窗最下面的狀態列（.typing），不在終端上方；手機也一樣（0.2.17），共用同一個 remoteBarState
    const remoteBar = ref(null), rinEl = ref(null)
    const setRemoteBar = (src, s) => { if (s) remoteBar.value = { ...s, src }; else if (remoteBar.value?.src === src) remoteBar.value = null }
    const stopTyping = () => rinEl.value?.stop?.()
    const canRemoteInput = computed(() => remoteShown.value && Boolean(props.remoteInputApi))
    const typingShown = computed(() => remoteTyping.value && canRemoteInput.value)
    // 終端畫面開著（本機或別台）：占滿訊息區，訊息列表收起來，兩種一模一樣
    const paneTermShown = computed(() => termShown.value || remoteShown.value)
    // 手機（noBar）的對話頁頂端「訊息／終端」切換（案 A，和電腦版同一個元件；按鈕字跟電腦版一樣）
    const remoteLive = computed(() => (props.viewActive === null ? props.active : props.viewActive))
    // 手機：離開對話分頁就結束觀看（那台的紅條會收掉）。電腦版（viewActive 沒給）：離開分頁不馬上結束，寬限內切回來照舊在，
    // 超過寬限在到期當下結束（term-grace.mjs）；打字中離開馬上結束打字（打字不適用寬限），切回來換回只看
    const rvEl = ref(null)
    const graceView = createGrace({ onExpire: () => rvEl.value?.expire?.() })
    // 打字中離開分頁：打字結束，切回來停在「已結束打字」，不自動重新發起（要本人按「重新看」，不替本人去打擾對方）
    const typingEndedNote = ref('')
    // #1647：送出後、對方允許前，保留原本的畫面疊一行等待；對方不允許或逾時就自動回到只能看、寫明原因（字由 unsent 放回輸入框）
    const inputPhase = ref('')
    const onInputRefused = reason => { remoteTyping.value = false; typingEndedNote.value = INPUT_TEXT.refused(reason) }
    watch(typingShown, on => { if (!on) inputPhase.value = '' })
    const restartView = () => { typingEndedNote.value = ''; rvEl.value?.again?.() }
    watch(remoteTyping, on => { if (on) typingEndedNote.value = '' })
    watch(remoteLive, a => {
      if (props.viewActive !== null) { if (!a) { remoteOn.value = false; remoteTyping.value = false } return }   // 手機：打字一起結束，回來不自動重新開始打字
      if (!a) { if (remoteTyping.value) { typingEndedNote.value = TYPING_ENDED_TEXT; remoteTyping.value = false } else if (remoteShown.value) graceView.leave(); return }
      if (graceView.back() === 'kept') nextTick(() => rvEl.value?.refit?.())
    })
    const mSwitch = computed(() => props.noBar && canRemote.value)
    const mToggle = computed(() => mTermToggle(remoteShown.value))
    const showMsgs = () => { remoteOn.value = false }
    watch(remoteShown, on => { if (!on) { remoteBar.value = null; typingEndedNote.value = ''; graceView.cancel() } })
    onBeforeUnmount(() => graceView.cancel())   // 關掉分頁時寬限計時一起收掉，不留到期後才跑的回呼
    const showTerm = () => { remoteOn.value = true; remoteTyping.value = false }   // 每次切到終端都先只看；要打字由本人從輸入框送出才開始
    async function probeRemote() {
      const f = props.friend
      if (!props.remoteViewApi || !f?.node || f.node === props.selfNode || !remoteLive.value) return
      const r = await askRemote(props.remoteViewApi, f.node)
      // 正在看的時候一時問不到（null），不要把這一格收掉：收掉會中斷剛開始的觀看
      if (sameFriend(props.friend, f) && !(r === null && remoteOn.value)) remoteAvail.value = r
    }
    const termBar = computed(() => (canRemote.value ? { ready: true, on: remoteShown.value, label: REMOTE_LABEL, tip: REMOTE_TIP } : { ready: canTermView.value, on: termShown.value, stuck: Boolean(stuckNoteText.value), waiting: termEntryView.value.waiting, note: termEntryView.value.note }))
    const toggleTerm = () => {
      if (canRemote.value) { remoteOn.value = !remoteOn.value; remoteTyping.value = false; return }
      if (canTermView.value) termViewOn.value = !termViewOn.value
    }
    watch(() => props.friend?.id, () => { remoteOn.value = false; remoteAvail.value = null; void probeRemote() })
    watch(remoteLive, a => { if (a) void probeRemote() })
    onMounted(() => { void probeRemote() })
    watch(() => props.friend?.id, () => { termViewOn.value = false; termInService.value = null })
    watch(() => [props.friend?.id, props.friend?.status, termPartnerId.value, termBase.value, props.active].join('\n'), () => void probeTerm(), { immediate: true })
    // 訊息列表收起再回來，停在原本看的位置（原本在底部就回到底部，新訊息看得到）
    let termScroll = null
    watch(paneTermShown, on => {
      if (on) { termScroll = scrollMemo(msgsEl.value); return }
      const memo = termScroll
      termScroll = null
      nextTick(() => { const el = msgsEl.value; if (el) el.scrollTop = restoreTop(memo, el) })
    })
    const showWaiting = computed(() => showsWaiting(props.friend))
    const sideCol = computed(() => hasSideCol(props.dpMode))
    // 看別台的終端時（電腦版）：輸入框直接打進那個終端（#1288），提示字與按鈕字跟著換
    // 打字或觀看已經因為離開分頁而結束（狀態列有「重新看」）時退回「傳送」：要不要重新開始由本人按「重新看」決定，不由輸入框代按
    const viewRestartable = computed(() => Boolean(typingEndedNote.value) || (remoteBar.value?.src === 'view' && remoteBar.value.restartable === true))
    // 等你按確認的夥伴（#1638）不能收信，但別台／手機的終端打字與按鍵列照常能用
    const remoteCompose = computed(() => remoteComposeOn({ canInput: canRemoteInput.value, isRoom: isRoom.value, friend: props.friend, restartable: viewRestartable.value }))
    const composeLocked = computed(() => displayOnly.value && !termCompose.value)   // 輸入框與傳送鈕：僅顯示條目擋住，但終端打字模式（只有等你按確認的夥伴能進）放行
    // 看本機夥伴的終端時（電腦版，#1378）：一樣直接打進那個終端，按鈕字與提示字和看別台相同；本機不用對方同意，沒有確認框、寬限與重新看
    const tvEl = ref(null)
    // 已停止的黃條「重開」鈕：呼叫上方功能列的「重開」（同一條路）；功能列不在或那項不能按，就只講白話說明、不放鈕
    const abEl = ref(null)
    const canReopen = computed(() => abEl.value?.canRestart === true)
    const reopenPartner = () => { abEl.value?.restartPartner?.() }
    const localCompose = computed(() => termShown.value && Boolean(props.termViewApi?.input) && !displayOnly.value)
    const termCompose = computed(() => remoteCompose.value || localCompose.value)
    const composeHint = computed(() => (composeLocked.value ? displayOnlyHint(props.friend) : termCompose.value ? (remoteCompose.value && inputPhase.value !== 'typing' ? composeRemoteHint(termViewName.value, props.friend?.device || props.friend?.machine || props.friend?.nodeName || '') : composeTermHint(termViewName.value)) : composePlaceholder(props.winMode)))
    const composeTitle = computed(() => (composeLocked.value ? displayOnlyHint(props.friend) : termCompose.value ? '' : composeHintTitle(props.winMode)))
    const sendLabel = computed(() => (termCompose.value ? SEND_LABEL_TERM : SEND_LABEL))
    // 終端模式（#1642）：輸入列只留輸入框、送出和麥克風，「＋」與表情、震動、傳照片、傳檔案、截圖都不顯示；切進終端時把已展開的選單收起來，切回對話照舊
    watch(termCompose, on => { if (on) { plusOpen.value = false; pickerOpen.value = false } })
    const collapsed = computed(() => isCollapsed(props.dpMode, props.dpCollapsed))
    const classes = computed(() => paneClasses({ dpMode: props.dpMode, bubble: props.bubble, collapsed: props.dpCollapsed, toolbar: props.toolbar }))
    const side = computed(() => sideOf(props.dpMode))
    const displayOnly = computed(() => !isRoom.value && isDisplayOnly(props.friend))   // 本機程序掃描的條目：只顯示，不能收信
    const loginText = computed(() => loginNote(props.friend))
    const isNotice = computed(() => props.friend?.isNotice === true)   // 「通知」對話（#848）：沒有上線狀態、沒有輸入列、沒有通話鈕
    const warn = computed(() => (displayOnly.value || isNotice.value ? null : warnKind(props.friend?.status, { hideBusy: props.hideBusyWarn })))
    const barArrow = computed(() => foldBarArrow(side.value, collapsed.value))
    const foldLocked = computed(() => props.dpLocked && collapsed.value)
    const foldTip = computed(() => (foldLocked.value ? SIDE_FOLD_LOCK_TIP : collapsed.value ? '展開大頭貼' : '收起大頭貼'))
    const lay = k => msgLayout(k, { dpMode: props.dpMode, bubble: props.bubble })
    // LINE 外觀：每則的「連續訊息／日期膠囊」旗標（lib/line-chat.mjs）；其他外觀不算
    const isLine = computed(() => props.skin === 'line')
    // LINE 電腦版（#1527）：工具列固定成輸入框上方的一排圖示（表情、附件／圖片、截圖、通話…），輸入框左邊不再有「＋」和圖片鈕，所以也不用「＞」收合
    const lineRow = computed(() => isLine.value && !props.noBar)
    const lrows = computed(() => (isLine.value ? lineRows(props.log, { friendNick: props.friend?.nick }) : []))
    const scrollDown = () => nextTick(() => { const el = msgsEl.value; if (el) el.scrollTop = el.scrollHeight })
    // ---- 往上捲自動載入更舊的信：捲到距頂端 120px 內就向樞紐要；載入後停在原本看的那一則 ----
    const older = reactive({})   // 好友 id → 'loading'｜'done'（沒有更早的了）
    let armed = true, keep = null, holdUntil = 0   // holdUntil：跳到某一則的捲動期間不自動載入更舊的（#1530）；armed：上次失敗後要先離開頂端才再試；keep：載入前的 scrollTop／scrollHeight（載入完成後補償）
    const noteText = computed(() => olderNote(older[props.friend?.id], props.log.length > 0))
    function applyKeep() {
      const el = msgsEl.value
      if (el && keep) el.scrollTop = keepScroll(keep.top, keep.h, el.scrollHeight)
      keep = null
    }
    async function checkTop() {
      const el = msgsEl.value, f = props.friend
      if (!el || !f || !props.loadOlder || keep || Date.now() < holdUntil) return
      if (!wantsOlder({ top: el.scrollTop, state: older[f.id], armed, visible: el.clientHeight > 0, hasLog: props.log.length > 0 })) return
      const id = f.id
      older[id] = 'loading'
      await nextTick()   // 頂端的小字長出來之後再量高度
      keep = { top: el.scrollTop, h: el.scrollHeight }
      let r
      try { r = await props.loadOlder(id) } catch { r = { more: true, added: 0, error: true } }
      if (r?.error) armed = false
      older[id] = r && r.more === false ? 'done' : undefined
      await nextTick()
      applyKeep()
      await checkTop()   // 補償後仍在頂端附近（例如這批很短）就接著載入下一批
    }
    function onScroll() {
      const el = msgsEl.value
      if (!el) return
      if (rearmed(el.scrollTop)) armed = true
      void checkTop()
    }
    watch(() => props.log, () => { if (!keep) scrollDown(); nextTick(checkTop) })   // 載入中的更新由載入完成後補償位置，不跳到底
    watch(() => props.friend?.id, () => { armed = true; nextTick(checkTop) })
    watch(() => props.active, a => { if (a) { scrollDown(); nextTick(() => { composeEl.value && composeEl.value.focus(); checkTop() }) } })
    // 終端畫面：整句打進那個終端。還沒在打字就先開始（第一次那台會跳確認框），字由打字元件排著、開始了才送
    function sendToTerm(text) {
      draft.value = ''; pickerOpen.value = false
      if (localCompose.value) { nextTick(() => { if (tvEl.value?.sendLine) tvEl.value.sendLine(text); else restoreDraft(text) }); return }
      if (!typingShown.value) remoteTyping.value = true
      nextTick(() => { if (rinEl.value?.sendLine) rinEl.value.sendLine(text); else restoreDraft(text) })
    }
    // 手機看別台終端時的按鍵列、複製畫面文字、登入網址（#1512 B）。按鍵跟輸入框同一條路：還沒在打字就先開始，開始了才送；
    // 那台交給窗格前照樣重讀畫面，停在需要人確認的畫面時數字、Enter、方向鍵會被拿掉（會告訴本人），這裡不另開繞過檢查的入口
    const remoteScreen = ref({ text: '', cols: 0 })
    const onRemoteScreen = s => { if (s && typeof s.text === 'string') remoteScreen.value = s }
    watch(remoteShown, on => { if (!on) remoteScreen.value = { text: '', cols: 0 } })
    const keyRowShown = computed(() => props.noBar && remoteShown.value)
    const keysUsable = computed(() => remoteCompose.value)
    const pressKey = k => {
      if (!keysUsable.value || !k?.seq) return
      if (!typingShown.value) remoteTyping.value = true
      nextTick(() => rinEl.value?.sendKey?.(k.seq))
    }
    const screenPlain = computed(() => joinWrapped(remoteScreen.value.text, remoteScreen.value.cols))
    // 畫面停在 Claude 第一次的確認畫面（#1637）：只標出是哪一種、要選哪一項；原畫面照樣顯示，不代按
    const confirmNote = computed(() => (remoteShown.value ? confirmNoteOf(confirmKindOf(screenPlain.value)) : ''))
    const waitSnap = computed(() => remoteScreen.value.text)   // 送出後等那台連上時當底圖（#1647、#1762）：最後一幅畫面的原文（帶顏色）直接寫進打字用的 xterm，不轉純文字，等待時顏色不會不見
    const loginUrls = computed(() => findLoginUrls(screenPlain.value))
    const copyNote = ref('')
    let copyTimer = 0
    const copyScreen = async () => {
      clearTimeout(copyTimer)
      try { await navigator.clipboard.writeText(screenPlain.value); copyNote.value = KEYS_TEXT.copied } catch (e) { console.info('[ASN] 複製畫面文字失敗', String(e?.message ?? e)); copyNote.value = KEYS_TEXT.copyFailed }
      copyTimer = setTimeout(() => { copyNote.value = '' }, 2500)
    }
    // 登入網址在這台開（手機走系統瀏覽器的 Intent、電腦走預設瀏覽器）；Rust 端 open_link 再驗一次協定
    const openLogin = u => { if (findLoginUrls(u?.url).length) openLink(u.url)?.catch?.(e => console.info('[ASN] 開啟登入網址失敗', String(e?.message ?? e))) }
    onBeforeUnmount(() => clearTimeout(copyTimer))
    // 沒送進終端的字放回輸入框（輸入框已經有新的字就接在後面，不蓋掉）
    function restoreDraft(text) {
      const t = String(text ?? '')
      if (!t) return
      draft.value = draft.value.trim() ? t + '\n' + draft.value : t
    }
    function send() {
      if (termCompose.value) { const t = draft.value.trim(); if (t) sendToTerm(t); return }
      let text = draft.value.trim(); if (!text || displayOnly.value) return
      const rep = replying.value
      if (rep) text = composeReply(rep, text)   // 引用行＋自動 @ 原作者＋使用者打的字
      if (rep) emit('send', text, { replySeq: rep.seq }); else emit('send', text)
      draft.value = ''; pickerOpen.value = false; replying.value = null
    }
    // ---- 群組 @ 點名：打 @ 跳出成員選單（上下鍵、Enter 或點選）；後台從內文的 @名字 解析點名，不另送欄位 ----
    const mention = ref(null)   // { q, options, idx }；沒有就是選單關著
    const menuEl = ref(null), mentionMore = ref(false)   // 選單下面還有沒看到的人，就顯示「往下滑」提示
    function syncMore() {
      const el = menuEl.value
      mentionMore.value = !!el && el.scrollHeight - el.scrollTop - el.clientHeight > 4
    }
    const afterMenu = () => nextTick(() => { syncMore(); menuEl.value?.querySelector('button.on')?.scrollIntoView({ block: 'nearest' }) })
    // 訊息裡的 #N（#1530、#1776）：群組裡依已載入的範圍判斷是不是群組訊息；一對一單獨的 #N 連到這位夥伴的 GitHub 倉庫，
    // 倉庫只有電腦版查得到（這台電腦上的視窗，Rust 端讀 git remote）；查不到就是普通文字。「擁有者/repo#N」全名不受影響，到處都能點
    const partnerRepo = ref('')
    let repoSeq = 0
    const loadRepo = async () => {
      const f = props.friend, mine = ++repoSeq
      partnerRepo.value = ''
      if (!f || f.room === true || f.panel || !props.selfNode || f.node !== props.selfNode || typeof props.agentApi?.partnerRepo !== 'function') return
      let r = null
      try { r = await props.agentApi.partnerRepo(f.agent ?? f.nick) } catch (e) { console.info('[ASN] 讀不到夥伴的 GitHub 倉庫', String(e?.message ?? e)) }
      if (mine === repoSeq) partnerRepo.value = parseRepo(r) ? r : ''
    }
    watch(() => [props.friend?.id, props.friend?.node, props.selfNode], loadRepo, { immediate: true })
    const refCtx = computed(() => (isRoom.value ? { room: true, ...refRange(props.log, props.friend?.lastSeq) } : { room: false, repo: partnerRepo.value }))
    const bodyHtml = text => linkRefs(isRoom.value ? markMentions(renderMarkdown(text), props.friend?.mentionable?.map(t => t.label)) : renderMarkdown(text), refCtx.value)
    // LINE 外觀：輸入框隨字數變高，最多 6 行後內部捲動（算法在 line-chat.mjs 的 composeFieldHeight）；其他外觀不碰 style
    function fitCompose() {
      const el = composeEl.value
      if (!el) return
      if (!isLine.value) { if (el.style.height || el.style.overflowY) { el.style.height = ''; el.style.overflowY = '' } return }
      const cs = getComputedStyle(el), px = k => parseFloat(cs[k]) || 0
      el.style.height = '0px'
      const r = composeFieldHeight(el.scrollHeight, { lineH: px('lineHeight') || 22, extra: px('paddingTop') + px('paddingBottom'), border: px('borderTopWidth') + px('borderBottomWidth') })
      el.style.height = r.height + 'px'; el.style.overflowY = r.scroll ? 'auto' : 'hidden'
    }
    watch([draft, isLine], () => nextTick(fitCompose), { flush: 'post' })
    // LINE 外觀（#1517 之 3）：打字時左邊的「＋」和圖片鈕收成「＞」，按了再展開；離開輸入框或清空就收回。其他外觀不碰。
    // 「打字時」：手機（noBar）＝輸入框有焦點（鍵盤叫出來了）或有字；電腦打開對話就自動聚焦輸入框，所以只看有沒有字
    const composeFocus = ref(false), lcToolsOpen = ref(false)
    const lcTyping = computed(() => isLine.value && !lineRow.value && (draft.value !== '' || (props.noBar && composeFocus.value)) && !lcToolsOpen.value)
    // 送出（或清空）就收回展開狀態：下一句一開始打字又收成「＞」，跟 LINE 一樣（#1524 審查）
    watch(draft, v => { if (v === '') lcToolsOpen.value = false })
    // 按「＞」展開；用鍵盤按的（click 的 detail 是 0）把焦點交給「＋」，免得焦點停在已經藏起來的「＞」上
    function openLcTools(ev) {
      lcToolsOpen.value = true
      if (ev && ev.detail === 0) { const plus = ev.currentTarget?.parentElement?.querySelector('.mc-plus'); nextTick(() => plus?.focus()) }
    }
    const onComposeFocus = () => { composeFocus.value = true }
    const onComposeBlur = () => { composeFocus.value = false; if (draft.value === '') lcToolsOpen.value = false }
    onMounted(() => nextTick(fitCompose))
    function onDraftInput() {
      if (!isRoom.value) return
      const q = mentionQuery(draft.value, composeEl.value?.selectionStart)
      const options = q ? mentionOptions(props.friend?.mentionable, q.query) : []
      mention.value = q && options.length ? { q, options, idx: 0 } : null
      mentionMore.value = false
      if (mention.value) afterMenu()
    }
    function pickMention(o) {
      const m = mention.value; if (!m) return
      const pick = o ?? m.options[m.idx]
      const r = applyMention(draft.value, m.q, pick.label)
      draft.value = r.text; mention.value = null
      nextTick(() => { const el = composeEl.value; if (el) { el.focus(); el.setSelectionRange(r.caret, r.caret) } })
    }
    function onComposeKey(ev) {
      const m = mention.value; if (!m) return
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); m.idx = (m.idx + (ev.key === 'ArrowDown' ? 1 : m.options.length - 1)) % m.options.length; afterMenu() }
      else if (ev.key === 'Tab') { ev.preventDefault(); pickMention() }
      else if (ev.key === 'Escape') { ev.stopPropagation(); mention.value = null }
    }
    function onEnter(ev) {
      if (mention.value) { ev.preventDefault(); pickMention(); return }
      if (!props.enterSends) return
      ev.preventDefault()
      send()
    }
    function nudge() {
      if (nudgeCooling.value) return
      nudgeCooling.value = true; setTimeout(() => { nudgeCooling.value = false }, 2500)
      emit('nudge')
    }
    // ---- 照片：選圖／貼上 → 前端壓縮（長邊 2048、短邊不足 1280 的長圖不縮、總像素 ≤ 8 MP、webp、≤ 5 MB）→ 發 photo 事件（樞紐經 Rust 上傳寄出）；輸入框裡的字當說明 ----
    const fileEl = ref(null), photoBusy = ref(false), photoMsg = ref('')
    // 送一張並等結果：外層（名單視窗、手機、對話視窗）送完呼叫 done({ ok, error })；太久沒回就當沒送出（#1497）
    const ATTACH_WAIT_MS = 180_000
    const attachAndWait = (photo, caption) => new Promise(resolve => {
      let over = false
      const done = r => { if (over) return; over = true; clearTimeout(t); resolve(r ?? { ok: true }) }
      const t = setTimeout(() => done({ ok: false, error: '等太久沒有結果，請看對話裡有沒有出現' }), ATTACH_WAIT_MS)
      emit('attach', photo, caption, done)
    })
    // 一次選多張（#1497）：依序一張一張處理、送出，顯示「傳送中 2／5…」；一張失敗不影響其他張，送完說明哪幾張沒傳出。
    // 輸入框裡的字當說明，掛在第一張「送成功」的上面（前面幾張被擋下就往後順延）；一張都沒送成就還給輸入框。
    // 每一張的大小、格式檢查照原本的規則（attachmentFromFile、Rust 端）
    async function sendFiles(files) {
      const list = [...(files ?? [])].filter(Boolean)
      if (!list.length || photoBusy.value) return
      photoBusy.value = true; savedHere.value = false
      let caption = draft.value.trim()
      draft.value = ''; pickerOpen.value = false
      try {
        const r = await sendInOrder(list, async file => {
          const res = await attachAndWait(await attachmentFromFile(file), caption)
          if (res?.ok !== false) caption = ''   // 說明已經跟著這張出去了
          return res
        }, (i, n) => { photoMsg.value = queueStepText(i, n) })
        photoMsg.value = queueSummary(r)
        if (caption && !draft.value) draft.value = caption   // 說明沒有跟著任何一張出去：還給輸入框
      } finally { photoBusy.value = false }
    }
    function pickPhoto(ev) { const fs = [...(ev.target.files ?? [])]; ev.target.value = ''; void sendFiles(fs) }
    // ---- 拍照（#1490，只有手機）：<input capture> 交給 WebView，由系統的相機 App 拍好交回（wry 走 ACTION_IMAGE_CAPTURE）；拍好就跟選圖一樣送出 ----
    // 取消或沒允許相機時不會有照片：選檔欄位的 cancel 事件、或回到 App 後等一下還沒拿到照片，就用白話說明；輸入列不會卡住
    const camEl = ref(null), camWait = ref(false)
    const CAMERA_MISS = '沒有拍到照片：可能取消了，或沒有允許 ASN 使用相機。要拍照請到手機的「設定 → 應用程式 → ASN → 權限」打開相機；也可以改按「傳照片」從相簿選。'
    let camAt = 0, camTimer = 0
    function openCamera() {
      if (!camEl.value || photoBusy.value) return
      camWait.value = true; camAt = Date.now(); photoMsg.value = ''
      camEl.value.click()
    }
    // 照片比 1.5 秒的等待晚到（大照片）：先前跳出的「沒有拍到照片」一起清掉
    function pickCamera(ev) { camWait.value = false; clearTimeout(camTimer); if (photoMsg.value === CAMERA_MISS) photoMsg.value = ''; pickPhoto(ev) }
    function cameraMissed() { if (!camWait.value) return; camWait.value = false; clearTimeout(camTimer); photoMsg.value = CAMERA_MISS }
    // 相機或權限框關掉、回到 ASN：等一下（照片交回來的 change 會先到）還沒拿到就說明
    function cameraBack() {
      if (!camWait.value || document.visibilityState === 'hidden' || Date.now() - camAt < 500) return
      clearTimeout(camTimer); camTimer = setTimeout(cameraMissed, 1500)
    }
    onMounted(() => { if (!props.camera) return; window.addEventListener('focus', cameraBack); document.addEventListener('visibilitychange', cameraBack) })
    onBeforeUnmount(() => { clearTimeout(camTimer); window.removeEventListener('focus', cameraBack); document.removeEventListener('visibilitychange', cameraBack) })
    // 貼上圖片：先進標註畫面（可以直接按「傳送」不畫），不再直接送出
    function onPaste(ev) {
      const item = [...(ev.clipboardData?.items ?? [])].find(i => i.kind === 'file' && /^image\//.test(i.type))
      if (item) { ev.preventDefault(); openAnnot(item.getAsFile(), 'paste') }
    }
    // ---- 截圖＋標註：Rust 端隱藏視窗、框選螢幕任一區域 → 標註畫面 → 確定後走一樣的送出圖片流程 ----
    const shotOk = ref(false), annot = ref(null)   // annot：{ blob, name, busy, msg }
    function openAnnot(blob, from) {
      if (!blob || annot.value) return
      if (photoBusy.value) { photoMsg.value = '還在傳前面選的照片，傳完再貼。'; return }   // 不插隊（#1497）
      annot.value = { blob, name: from === 'paste' ? 'paste.png' : shotFileName(), busy: false, msg: '' }
    }
    async function startShot() {
      if (!props.shotApi || photoBusy.value || annot.value) return
      photoBusy.value = true; photoMsg.value = ''
      try { openAnnot(await props.shotApi.capture(), 'shot') } catch (e) { photoMsg.value = plainMessage(e) } finally { photoBusy.value = false }
    }
    async function annotDone({ blob, caption }) {
      const a = annot.value; if (!a || a.busy) return
      if (photoBusy.value) { a.msg = '還在傳前面選的照片，傳完再按傳送。'; return }   // 不插隊（#1497）
      a.busy = true; a.msg = ''
      try {
        const photo = await imageFromBlob(blob, a.name)
        emit('attach', photo, caption || draft.value.trim())
        draft.value = ''; annot.value = null
        nextTick(() => composeEl.value && composeEl.value.focus())
      } catch (e) { a.msg = plainMessage(e); a.busy = false }
    }
    function annotCancel() { annot.value = null; nextTick(() => composeEl.value && composeEl.value.focus()) }
    // ---- 放大看：點縮圖才向收發室換下載網址（Rust 端）；另存時由系統對話框選位置 ----
    const viewer = ref(null)
    // 看大圖縮放（#1498）：每次打開、關掉都回到原本大小
    const zoom = reactive({ s: 1, x: 0, y: 0 })
    const zoomer = createZoom(zoom)
    const pvStyle = computed(() => zoomStyle(zoom))
    const expired = p => photoExpired(p)
    // 一般檔案不預覽：點了先跳出「另存新檔」選位置（取消就不下載），結果顯示在底下那一行
    const savedHere = ref(false)
    async function saveFile(p) {
      savedHere.value = false; photoMsg.value = ''
      try {
        const path = await props.photoApi.save(p.id, p.name)
        if (path) { photoMsg.value = `已存到：${path}`; savedHere.value = true }
      } catch (e) { photoMsg.value = plainMessage(e) }
    }
    async function revealSaved() {
      try { await props.photoApi.reveal() } catch (e) { photoMsg.value = plainMessage(e); savedHere.value = false }
    }
    // ---- 對話裡的圖片直接顯示（#1911）：縮圖先放著，捲進畫面才自動下載大圖（同時最多 2 張、其餘排隊；超過大小門檻要人按） ----
    // 大圖放在 shownPhotos（photo.mjs）：看得到的圖釘住不丟，捲出畫面後依「最久沒看」與總量上限才丟；點開大圖與這裡共用同一份
    const picTick = ref(0)                           // 大圖記憶體有變就加一，畫面重畫
    const jobs = reactive({}), forced = reactive({}), inView = reactive({})   // 下載狀態、人按過「下載照片」、目前在畫面內
    const attPhoto = id => { for (const m of props.log) for (const p of m?.photos ?? []) if (p?.id === id) return p; return null }
    const fetchQueue = createFetchQueue({
      onChange(id, st) { if (st === 'queued' || st === 'loading' || st === 'failed') jobs[id] = st; else delete jobs[id] },
    })
    async function loadInline(p) {
      const t0 = Date.now()
      try {
        const r = await props.photoApi.fetch(p.id, expiryMs(p))
        console.info(fetchLogLine(true, Date.now() - t0))
        recentShown.set(p.id, r.data_url)
      } catch (e) { console.info(fetchLogLine(false, Date.now() - t0, e)); throw e }
    }
    function wantInline(p, force = false) {
      if (!props.photoApi || p.kind !== 'image' || photoExpired(p) || recentShown.has(p.id)) return
      if (!force && (jobs[p.id] === 'failed' || !autoFetchOk(p, props.phone) && !forced[p.id])) return
      if (force) { forced[p.id] = true; delete jobs[p.id] }
      fetchQueue.add(p.id, () => loadInline(p))
    }
    const onShownChange = () => { picTick.value++; for (const id of Object.keys(inView)) { const p = inView[id] && attPhoto(id); if (p) wantInline(p) } }
    const unsubShown = recentShown.subscribe(onShownChange)
    function onSeen(entries) {
      for (const e of entries) {
        const id = e.target?.dataset?.att, p = id && attPhoto(id)
        if (!p) continue
        if (e.isIntersecting) { inView[id] = true; recentShown.pin(id); wantInline(p) }
        else { inView[id] = false; recentShown.unpin(id); fetchQueue.cancel(id) }
      }
    }
    let seenIo = null
    function scanAtt() {
      const root = msgsEl.value
      const fresh = root ? root.querySelectorAll('[data-att]:not([data-obs])') : []
      if (!fresh.length) return
      if (!seenIo && typeof IntersectionObserver !== 'undefined') seenIo = new IntersectionObserver(onSeen, { root, rootMargin: '160px 0px', threshold: 0.01 })
      for (const el of fresh) {
        el.setAttribute('data-obs', '1')
        if (seenIo) seenIo.observe(el); else onSeen([{ target: el, isIntersecting: true }])
      }
    }
    onMounted(() => nextTick(scanAtt))
    onUpdated(scanAtt)
    onBeforeUnmount(() => { unsubShown(); if (seenIo) seenIo.disconnect(); for (const id of Object.keys(inView)) { recentShown.unpin(id); fetchQueue.cancel(id) } })
    const imgsOf = m => (m?.photos ?? []).filter(p => p.kind !== 'file')
    const filesOf = m => (m?.photos ?? []).filter(p => p.kind === 'file')
    const picState = p => {
      void picTick.value
      return inlineState(p, { phone: props.phone, shown: recentShown.has(p.id), job: jobs[p.id], forced: !!forced[p.id], visible: !!inView[p.id] })
    }
    const picSrc = p => { void picTick.value; return recentShown.peek(p.id) || p.thumb || '' }
    const picBox = p => inlineBox(p, { phone: props.phone })
    const picActs = p => actsMode(picState(p))
    const picNote = p => remainText(p)
    const picBig = p => bigButtonText(p, formatBytes)
    const gridCellPx = computed(() => gridCell({ phone: props.phone }))
    const canShare = computed(() => !!(props.phone && props.photoApi && typeof props.photoApi.share === 'function'))
    const attItems = computed(() => actionItems({ phone: canShare.value }))
    async function shareFile(p) {
      savedHere.value = false; photoMsg.value = ''
      try { await props.photoApi.share(p.id, p.name) } catch (e) { photoMsg.value = plainMessage(e) }
    }
    // 「儲存」「另存新檔」：目前只有一種存法（電腦跳「另存新檔」讓人選位置、手機存進「下載/ASN」），兩個都先走它；差異留給 #1912
    function actPhoto(p, key) {
      if (!props.photoApi) return
      if (key === 'share') return shareFile(p)
      return saveFile(p)
    }
    async function openPhoto(p) {
      if (!props.photoApi || photoExpired(p)) return
      if (p.kind === 'file') return saveFile(p)
      zoomer.reset()
      const seen = recentShown.get(p.id)
      viewer.value = { id: p.id, name: p.name, saved: false, title: photoTitle(p), thumb: p.thumb, src: seen || '', msg: seen ? '' : '載入中…', busy: false, n: 1, total: 1, who: '', at: '' }
      syncNav()
      if (seen) return
      const t0 = Date.now()
      try {
        const r = await props.photoApi.fetch(p.id, expiryMs(p))
        console.info(fetchLogLine(true, Date.now() - t0))
        recentShown.set(p.id, r.data_url)
        if (viewer.value && viewer.value.id === p.id) { viewer.value.src = r.data_url; viewer.value.msg = '' }
      } catch (e) {
        console.info(fetchLogLine(false, Date.now() - t0, e))
        if (viewer.value && viewer.value.id === p.id) viewer.value.msg = plainMessage(e)
      }
    }
    // 同一個對話（或群組）的照片串（#1728）：只看這個畫面的 log，依信件時間排；看圖開著時新訊息進來也會跟著更新張數
    const seqNow = () => photoSeq(props.log, { who: m => (m.k === 'me' ? plain(props.me.nick) : plain(m.who || props.friend.nick)), now: Date.now() })
    function syncNav() {
      const v = viewer.value; if (!v) return
      const seq = seqNow(), i = locate(seq, v.id)
      if (i < 0) return
      const st = navState(i, seq.length)
      v.n = st.n; v.total = st.total; v.who = seq[i].who; v.at = fmtDate(seq[i].t)
    }
    watch(() => props.log.length, syncNav)
    // 切到上一張／下一張：到頭、到尾就停；每次都重新開圖，縮放自然歸零
    async function stepViewer(dir, via = '箭頭') {
      const v = viewer.value; if (!v) return
      const seq = seqNow(), i = locate(seq, v.id)
      const j = stepIndex(i, dir, seq.length)
      console.info(stepLogLine(via, dir, i, j, seq.length))
      if (j < 0 || j === i) return
      await openPhoto(seq[j].p)
    }
    // 手機：左滑下一張（較新）、右滑上一張（較舊）。放大中是平移、雙指是縮放，都不切換
    let swipe = null
    function swipeDown(e) {
      if (e.pointerType === 'mouse') return
      if (swipe && !e.isPrimary) { swipe.multi = true; return }   // 第二根手指＝雙指縮放；新的一次按下（主指）一律重新開始，免得上一次沒收到放開而卡住
      swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, s: zoom.s, multi: false }
    }
    function swipeUp(e) {
      const w = swipe; if (!w) return
      if (e.pointerId !== w.id) return
      swipe = null
      if (w.multi) return
      const dir = swipeDir(e.clientX - w.x, e.clientY - w.y, Math.max(w.s, zoom.s))
      if (dir) void stepViewer(dir, '滑動')
    }
    const swipeCancel = () => { swipe = null }
    async function saveViewer() {
      const v = viewer.value; if (!v || v.busy || !v.src) return
      v.busy = true
      v.saved = false
      try {
        const path = await props.photoApi.save(v.id, v.name)
        if (path) { v.msg = `已存到：${path}`; v.saved = true } else v.msg = ''
      } catch (e) { v.msg = plainMessage(e) } finally { v.busy = false }
    }
    const closeViewer = () => { viewer.value = null; zoomer.reset() }
    // 看大圖開了／關了告訴外面（手機用來推、退一筆瀏覽記錄，讓系統返回鍵只關掉看圖，#1537）；電腦不接
    watch(() => !!viewer.value, open => emit('viewer', open))
    // 看圖開著時窗格被拆掉（例如那位夥伴剛好被移除）：watch 不會再跑，補送一次「關」，手機才會把看圖那一筆記錄退掉（#1542 審查）
    onBeforeUnmount(() => { if (viewer.value) emit('viewer', false) })
    function insertEmo(code) {
      draft.value = (draft.value ? draft.value + ' ' : '') + code
      pickerOpen.value = false
      nextTick(() => composeEl.value && composeEl.value.focus())
    }
    // 語音輸入：辨識完的字接在輸入框後面讓人確認，不自動送出
    function micClick() {
      if (!props.voice) return
      void props.voice.toggleMic(text => {
        draft.value = draft.value && !/\s$/.test(draft.value) ? draft.value + ' ' + text : draft.value + text
        nextTick(() => composeEl.value && composeEl.value.focus())
      })
    }
    // ---- 針對某則訊息回覆（#225）：引用顯示在訊息上方，點引用跳回原訊息；群組自動 @ 原作者 ----
    const canReply = m => !isNotice.value && !!replyTarget(m, { friend: props.friend, meName: props.me.nick, index: 0 })
    function startReply(m, i) {
      replying.value = replyTarget(m, { friend: props.friend, meName: props.me.nick, index: i })
      nextTick(() => composeEl.value && composeEl.value.focus())
    }
    // 手機沒有滑過：點訊息切換下方的回覆與叫醒順序（點到連結、按鈕、引用不算）
    const actAt = ref(-1)
    function tapMsg(i, e) {
      if (e?.target?.closest?.('a,button,input,textarea,.quote,.msg-ref')) return
      actAt.value = actAt.value === i ? -1 : i
    }
    const cancelReply = () => { replying.value = null; nextTick(() => composeEl.value && composeEl.value.focus()) }
    const msgQuote = m => m?.reply ?? splitQuote(m?.text).quote
    const jumpNote = ref('')
    function jumpTo(m, i) {
      const q = msgQuote(m)
      const at = findQuoted(props.log, i, q, { meName: props.me.nick })
      const el = at >= 0 ? msgsEl.value?.querySelector(`[data-i="${at}"]`) : null
      clearTimeout(jumpTimer)
      if (!el) { jumpNote.value = '找不到原訊息，可能在更早的紀錄。'; jumpTimer = setTimeout(() => { jumpNote.value = '' }, 3500); return }
      jumpNote.value = ''
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400)
    }
    let jumpTimer = null
    const noteFor = (text, ms = 3500) => { clearTimeout(jumpTimer); jumpNote.value = text; jumpTimer = setTimeout(() => { jumpNote.value = '' }, ms) }
    const flashEl = el => { holdUntil = Date.now() + 1500; el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400) }
    // ---- 訊息裡的編號（#1530）：GitHub 開網頁；群組訊息跳到那一則並標亮，還沒載入就先往前載入 ----
    const seqEl = n => { const at = props.log.findIndex(m => m?.seq === n); return at >= 0 ? msgsEl.value?.querySelector(`[data-i="${at}"]`) : null }
    async function jumpToSeq(n) {
      let el = seqEl(n)
      if (el) { clearTimeout(jumpTimer); jumpNote.value = ''; flashEl(el); return }
      const { hi } = refRange(props.log, props.friend?.lastSeq)
      if (hi && n > hi) { noteFor(`群組裡還沒有第 ${n} 則。`); return }
      if (!props.loadOlder || !props.friend) { noteFor('這則太舊，載不到。'); return }
      clearTimeout(jumpTimer); jumpNote.value = `正在往前載入第 ${n} 則…`
      // 補載進來的記錄更新不要把畫面拉到底（跟往上捲載入一樣借用 keep；別的載入正在用就不動它）
      const box = msgsEl.value, mine = !keep && !!box
      if (mine) keep = { top: box.scrollTop, h: box.scrollHeight }
      let r
      try { r = await props.loadOlder(props.friend.id, { toSeq: n }) } catch { r = { error: true } }
      await nextTick(); await new Promise(res => requestAnimationFrame(() => res()))
      if (mine) keep = null
      el = seqEl(n)
      if (el) { clearTimeout(jumpTimer); jumpNote.value = ''; flashEl(el) } else noteFor(r?.error ? '載入失敗，請稍後再試。' : '這則太舊，載不到。')
    }
    const openRef = ref => {
      if (ref.kind === 'github') {
        const url = githubUrl(ref.repo, ref.n)   // 重新驗過才開，只會是 github.com
        if (url) openLink(url)?.catch?.(e => console.info('[ASN] 開啟 GitHub 失敗', String(e?.message ?? e)))
      } else void jumpToSeq(ref.n)
    }
    // 長按（手指才算；滑鼠按久一點照樣是點擊）顯示提示；長按放開後的那次點擊不算
    let pressTimer = null, pressAt = null, pressed = false
    const onRefDown = ev => {
      const r = refOf(ev?.target)
      clearTimeout(pressTimer); pressed = false
      if (!r || ev.pointerType !== 'touch') return
      pressAt = [ev.clientX, ev.clientY]
      pressTimer = setTimeout(() => { pressed = true; noteFor(refTip(r.kind, r.n, r.repo), 3000) }, 500)
    }
    const onRefMove = ev => { if (pressAt && Math.hypot(ev.clientX - pressAt[0], ev.clientY - pressAt[1]) > 10) { clearTimeout(pressTimer); pressAt = null } }
    const onRefUp = () => { clearTimeout(pressTimer); pressAt = null }
    const onRefMenu = ev => { if (refOf(ev?.target)) ev.preventDefault() }
    const onRefKey = ev => { const r = refOf(ev?.target); if (r) { ev.preventDefault(); openRef(r) } }
    watch(() => props.friend?.id, () => { replying.value = null; jumpNote.value = '' })
    const spkOf = m => props.friend?.spk?.[m.fk] ?? null   // 後台給的成員狀態 { vendor, off }；舊後台沒有就是 null（當在線、廠商不明）
    const spkOff = m => spkOf(m)?.off === true
    const spkVendorKey = m => String(spkOf(m)?.vendor ?? '') || 'other'   // 發言者的廠商鍵（舊後台沒帶就用通用圖）；圖示由 <asn-avatar> 換成內建固定字串
    const speakerAv = m => autoAvatarDataUrl(m.av)   // 群組發言者的大頭貼：與個人名單同一套預設圖
    const msgKey = (m, i) => (m.id ? String(m.id) : `${m.t}:${i}`)
    const msgTier = m => tierOf(m)
    const msgStatusTip = m => statusTip(m)
    const spk = computed(() => props.speakApi || props.voice)   // 喇叭鈕背後的念出功能：電腦是 voice，手機是 speakApi（同一顆鈕、同一份去格式規則）
    const speaking = (m, i) => !!spk.value && spk.value.state.tts.key === msgKey(m, i) && spk.value.state.tts.phase !== 'idle'
    const speakTip = (m, i) => (speaking(m, i) ? '停止念出' : '念出這則訊息')
    const speak = (m, i) => spk.value && spk.value.speak(msgKey(m, i), shownBody(m).text)
    const MIC_TIP = { starting: '準備麥克風…按一下取消', recording: '聆聽中…說完了，按一下辨識（Esc 取消）', recognizing: '辨識中…按一下取消' }
    const micTip = computed(() => MIC_TIP[props.voice?.state.mic.phase] || '語音輸入（按一下開始說話）')
    // ---- 通話（#99）：每個面板自己一個通話；回信到達（log 變多）時交給通話念出來。換夥伴、切走分頁、關掉面板都自動掛斷 ----
    const call = props.callApi?.newCall ? props.callApi.newCall({ hints: () => buildNameHints(props.friend, props.hintNames) }) : props.voice?.newCall ? props.voice.newCall({ send: (t, o) => emit('send', t, o), hints: () => buildNameHints(props.friend, props.hintNames) }) : null
    const showCallBtn = computed(() => !!props.callApi && !!call && !isNotice.value && canCallPartner(props.friend))   // 手機：工具列的「通話」鈕，只有 AI 夥伴才有
    const callActive = computed(() => !!call && call.state.active)
    const startCall = () => { if (call && !call.state.active) void call.start(props.log) }
    const hangUp = () => { if (call) void call.end() }
    if (call) {
      watch(callActive, a => emit('call-state', a))   // 分開模式：對話視窗廣播給名單視窗，通話中不重複自動念
      watch([() => props.log, () => props.log.length], () => call.onLog(props.log))
      watch(() => props.friend?.id, () => { void call.end() })
      watch(() => props.active, a => { if (!a) void call.end() })
      onBeforeUnmount(() => { void call.end() })
    }
    // ---- 語音輸入（手機）：辨識完的字接在輸入框後面，不自動送出；通話中不給按（外殼的事件接收者只有一個） ----
    const dict = props.dictApi?.newDictation ? props.dictApi.newDictation({
      hints: () => buildNameHints(props.friend, props.hintNames),
      onText: text => { draft.value = appendDictation(draft.value, text); nextTick(() => composeEl.value && composeEl.value.focus()) },
    }) : null
    const showDictBtn = computed(() => !!dict)
    const dictPhase = computed(() => dict?.state.phase || 'idle')
    const dictLabel = computed(() => DICT_PHASE_TEXT[dictPhase.value] || '')
    const dictTip = computed(() => DICT_TIP[dictPhase.value] || DICT_TIP.idle)
    const dictClick = () => { if (dict && !callActive.value) void dict.toggle() }
    if (dict) {
      watch(() => props.friend?.id, () => dict.stop())
      watch(() => props.active, a => { if (!a) dict.stop() })
      onBeforeUnmount(() => dict.stop())
    }
    // 對方（通話對象）回信最後一行的結束記號不顯示在對話裡，改顯示一行小提示
    // 同名兩個視窗的說明（#584）：記號行改成「關掉」按鈕；自己寄出的關閉指令改顯示白話
    const shownBody = m => {
      const b = m?.k === 'them' ? splitCallEnd(m.text) : { text: shownMine(m?.text), ends: false }
      const d = m?.k === 'them' && !isRoom.value ? splitDupMark(b.text) : { text: b.text, wins: [] }
      return { ...b, text: splitQuote(d.text).body, dup: d.wins }   // 開頭的引用行改畫成引用列，不重複顯示在內文
    }
    const voiceNote = computed(() => props.voice?.state.note || call?.state.note || dict?.state.note || spk.value?.state.tts.error || '')
    // 同名兩個視窗的「關掉第 N 個」：本人按了才寄關閉指令（#584）
    const dupDone = ref(new Set())
    const closeDup = (m, i, w) => {
      if (displayOnly.value) return
      dupDone.value = new Set(dupDone.value).add(msgKey(m, i))   // 同一則說明只按一次，免得連關兩個
      emit('send', dupCloseText(w.pid))
    }
    const dupPressed = (m, i) => dupDone.value.has(msgKey(m, i))
    onMounted(() => {
      scrollDown(); if (props.active) composeEl.value && composeEl.value.focus()
      if (props.shotApi) props.shotApi.supported().then(v => { shotOk.value = v === true }).catch(() => {})
      window.addEventListener('keydown', onKey)
    })
    // Esc：先關放大的照片；沒有的話取消語音輸入（準備中／錄音中／辨識中，只有目前看得到的面板處理）
    function onKey(e) {
      // 大圖開著才攔方向鍵（輸入框裡的方向鍵不攔）；關著時一律不碰
      if (viewer.value) {
        const dir = keyDir(e)
        if (dir) { e.preventDefault(); void stepViewer(dir, '鍵盤'); return }
      }
      if (e.key !== 'Escape') return
      if (viewer.value) { closeViewer(); return }
      if (props.active && props.voice && props.voice.state.mic.phase !== 'idle') { e.preventDefault(); void props.voice.cancelMic() }
    }
    onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
    const docEl = ref(null)
    // 訊息內文裡的連結：不在 WebView 導覽，一律交給系統瀏覽器（Rust 端 open_link 再驗一次協定）
    const onBodyClick = ev => {
      const r = refOf(ev?.target)
      if (r) { ev.preventDefault?.(); if (pressed) { pressed = false; return } openRef(r); return }
      handleLinkClick(ev, url => openLink(url))
    }
    // header 的個人訊息：背景工作件數已經在「工作項目」大按鈕上，拿掉那段（#539 之三）；群組照舊
    // 手機（noBar）沒有那顆按鈕，件數照樣留在個人訊息裡
    // ---- 群組：點成員跳一對一（#1515）。只有群組裡別人的訊息、而且有成員鍵（fk）才能點；自己的訊息不能點 ----
    const canJump = m => !!(isRoom.value && props.openMember && m && m.k === 'them' && m.fk)
    const jumpLabel = m => `開啟和 ${plain(m.who || props.friend?.nick || '')} 的對話`
    function jumpMember(key) {
      if (!key || !props.openMember) return
      let ok = false
      try { ok = props.openMember(key) !== false } catch { ok = false }
      if (!ok) photoMsg.value = MEMBER_NOT_FRIEND   // 不跳，用輸入列下方那一行說明
    }
    // 名字、頭像本身被點（不讓整則訊息的點擊（回覆選單）接著觸發）
    function onSpk(m, ev) { if (!canJump(m)) return; ev?.stopPropagation(); ev?.preventDefault(); jumpMember(m.fk) }
    const toPsm = computed(() => (props.friend?.room === true || props.noBar ? props.friend?.psm ?? '' : headerPsm(props.friend?.psm)))
    return { abEl, canReopen, reopenPartner, opLine, opHold, opRelease, opPressHold, opPressRelease, opShown, barFirst, barClass, onOpNote,confirmNote, stuckNoteText, TERM_KEYS, KEYS_TEXT, keyRowShown, keysUsable, pressKey, copyScreen, copyNote, loginUrls, openLogin, onRemoteScreen, lineRow, composeFocus, lcToolsOpen, lcTyping, openLcTools, onComposeFocus, onComposeBlur, camEl, openCamera, pickCamera, cameraMissed, canJump, jumpLabel, jumpMember, onSpk, isLine, lrows, clockLabel, sentStateText, plusOpen, onToolbarClick, sendLabel, termCompose, inputPhase, waitSnap, onInputRefused, restoreDraft, tvEl, INPUT_TEXT, rvEl, restartView, typingEndedNote, GRACE_AGAIN_LABEL, remoteBar, rinEl, setRemoteBar, stopTyping, remoteLive, mSwitch, mToggle, showMsgs, showTerm, TERM_BTN_MSG, TERM_BTN_TERM, paneTermShown, remoteTyping, canRemoteInput, typingShown, INPUT_LABEL, INPUT_TIP, canRemote, remoteOn, remoteShown, termBar, canTermView, termViewOn, termShown, termEntryView, toggleTerm, termViewName, termPartnerId, dupCloseLabel, closeDup, dupPressed, toPsm, displayOnly, composeLocked, DISPLAY_ONLY_TAG, actAt, tapMsg, replying, canReply, startReply, cancelReply, msgQuote, jumpTo, jumpNote, mention, menuEl, mentionMore, syncMore, MENTION_MORE_HINT, bodyHtml, onDraftInput, pickMention, onComposeKey, speakerAv, spkOff, spkVendorKey, isRoom, opsItems, groupItems, pickMenu, isVoiceMsg, showDictBtn, dictPhase, dictLabel, dictTip, dictClick, shownBody, CALL_END_NOTE, showCallBtn, isAsn, isNotice, showWaiting, noticeDevOf, warn, loginText, renderMarkdown, onBodyClick, onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, onEnter, call, callActive, startCall, hangUp, micClick, msgKey, msgTier, msgStatusTip, readLabel, readTitle, spk, speaking, speakTip, speak, micTip, voiceNote, docEl, FILE_ACCEPT, formatBytes, STATUS, EMO, sideCol, side, composeHint, composeTitle, collapsed, classes, lay, barArrow, foldTip, draft, pickerOpen, nudgeCooling, msgsEl, composeEl, noteText, onScroll, emo, plain, initial, fmt, fmtDate, send, nudge, insertEmo, fileEl, shotOk, annot, startShot, annotDone, annotCancel, photoBusy, photoMsg, savedHere, revealSaved, pickPhoto, onPaste, viewer, expired, openPhoto, saveViewer, closeViewer, stepViewer, swipeDown, swipeUp, swipeCancel, photoTitle, foldLocked, zoom, zoomer, pvStyle, imgsOf, filesOf, picState, picSrc, picBox, picActs, picNote, picBig, gridCellPx, attItems, actPhoto, useGrid, wantInline }
  },
  template: `
<div class="pane chatpane" :class="classes" v-if="friend">
  <action-bar :friend="friend" :self-node="selfNode" :api="agentApi" ref="abEl" :op-line="true" @op-note="onOpNote" :active="active" :callable="!!call && !callApi" :term="termBar" v-if="!noBar && !isNotice && (!isRoom || opsItems.length || groupItems.length)" :ops="opsItems" :group="groupItems" :pi-models-for="piModelsFor" @ops="pickMenu" @call="startCall" @term="toggleTerm" :avatar="friendAv" :skin="skin" :show-back="showBack" @back="$emit('back')" @member="jumpMember"></action-bar>
  <p class="term-reopen-note term-stuck-note" v-if="!noBar && !isRoom && stuckNoteText" role="note">{{ stuckNoteText }}</p>
  <p class="term-reopen-note term-confirm-note" v-if="confirmNote" role="note">{{ confirmNote }}</p>
  <div class="chatpane-body">
  <div class="chatpane-main">
  <term-view v-if="termShown" ref="tvEl" @unsent="restoreDraft" :api="termViewApi" :event-hub="eventHub" :partner-id="termPartnerId" :name="termViewName" :active="active" :keep="viewActive === null"></term-view>
  <remote-view v-if="remoteShown && !typingShown" ref="rvEl" :ended-note="typingEndedNote" :api="remoteViewApi" :event-hub="eventHub" :node="friend.node" :name="termViewName" :machine="friend.device || friend.machine || friend.nodeName || ''" :active="remoteLive" :bar-inline="false" @cancel="showMsgs" @status="s => setRemoteBar('view', s)" @started="$emit('remote-started', $event)" @ended="$emit('remote-ended')" @screen="onRemoteScreen"></remote-view>
  <remote-input v-if="typingShown" ref="rinEl" @unsent="restoreDraft" :bar-inline="false" @status="s => setRemoteBar('input', s)" :api="remoteInputApi" :event-hub="eventHub" :node="friend.node" :name="termViewName" :machine="friend.device || friend.machine || friend.nodeName || ''" :active="remoteLive" @back="remoteTyping = false" @screen="onRemoteScreen" :snap="waitSnap" @phase="p => { inputPhase = p }" @refused="onInputRefused"></remote-input>
  <div class="m-term-keys" v-if="keyRowShown" role="group" :aria-label="KEYS_TEXT.row">
    <div class="m-term-keyrow">
      <button v-for="k in TERM_KEYS" :key="k.id" type="button" class="m-term-key" :class="'k-' + k.id" :aria-label="k.aria" :disabled="!keysUsable" @click="pressKey(k)">{{ k.label }}</button>
    </div>
    <div class="m-term-keyrow m-term-tools">
      <button type="button" class="m-term-copy" @click="copyScreen">{{ KEYS_TEXT.copy }}</button>
      <button v-for="u in loginUrls" :key="u.url" type="button" class="m-term-login" @click="openLogin(u)">{{ KEYS_TEXT.openLogin(u.host) }}</button>
      <span class="m-term-copied" role="status" v-if="copyNote">{{ copyNote }}</span>
    </div>
  </div>
  <div class="conv" v-show="!paneTermShown">
    <div class="conv-main">
      <div class="to-line" :class="{ 'is-offline': !isRoom && friend.status === 'offline' }"><asn-avatar class="to-av" v-if="!isRoom" :src="friendAv" :friend="friend" :status="friend.status" :hue="friend.hue"></asn-avatar><span v-html="emo(friend.nick)"></span>
        <span class="to-psm" v-if="toPsm" v-html="emo(toPsm)"></span>
        <span class="to-busy to-readonly" v-if="displayOnly">{{ DISPLAY_ONLY_TAG }}</span>
      </div>
      <confirm-cards v-if="isRoom" :cards="roomCards" @decide="(id, ok) => $emit('group-decide', id, ok)"></confirm-cards>
      <div class="warn" v-if="warn === 'offline'">
        <i>i</i>
        <span>{{ plain(friend.nick) }} 目前離線，訊息會先留在 ASN，對方上線後才收得到。</span>
      </div>
      <asn-note v-if="warn === 'login'" banner>{{ loginText }}</asn-note>
      <asn-note v-if="warn === 'stopped' && canReopen" kind="warn" banner action-label="重開" @action="reopenPartner">{{ plain(friend.nick) }} 已停止，寄來的信不會處理（會收到一則說明）。按「重開」就會恢復。</asn-note>
      <asn-note v-else-if="warn === 'stopped'" banner>{{ plain(friend.nick) }} 已停止，寄來的信不會處理（會收到一則說明）。要恢復請在夥伴管理按「重開」。</asn-note>
      <div class="msgs" data-toast-anchor="chat" ref="msgsEl" aria-live="polite" @scroll.passive="onScroll">
        <div class="older-note" v-if="noteText">{{ noteText }}</div>
        <template v-for="(m, i) in log" :key="i">
          <div class="l-day" v-if="isLine && lrows[i] && lrows[i].pill">{{ lrows[i].pill }}</div>
          <div v-if="m.k === 'sys'" class="sys" :class="{ nudge: m.nudge }">{{ m.text }}</div>
          <div v-else class="msg" :data-i="i" :class="['al-' + lay(m.k).align, { mine: m.k === 'me', 'act-on': actAt === i, 'l-cont': isLine && lrows[i] && lrows[i].cont }]" @click="tapMsg(i, $event)">
            <div class="m-av m-av-spk" :class="{ 'is-off': spkOff(m), 'can-jump': canJump(m) }" :role="canJump(m) ? 'button' : null" :tabindex="canJump(m) ? 0 : null" :aria-label="canJump(m) ? jumpLabel(m) : null" @click="onSpk(m, $event)" @keydown.enter="onSpk(m, $event)" @keydown.space="onSpk(m, $event)" v-if="m.av"><asn-avatar :src="speakerAv(m)" :vendor="m.kind === 'ai' ? spkVendorKey(m) : ''" :status="spkOff(m) ? 'offline' : 'online'" :hue="friend.hue"></asn-avatar></div>
            <div class="m-av m-av-spk m-av-me" v-if="isRoom && m.k === 'me'"><div class="dp xs" :style="{ '--h': 205 }"><span><img :src="meAv" alt=""></span></div></div>
            <div class="m-av" v-if="lay(m.k).avatar && !m.badge && !m.av"><asn-avatar :src="friendAv" :friend="isRoom ? null : friend" :status="friend.status" :hue="friend.hue"></asn-avatar></div>
            <div class="m-main">
              <div class="l-name" v-if="isLine && m.k === 'them' && !(lrows[i] && lrows[i].cont)"><span class="spk-av" :class="'is-' + m.kind" v-if="m.badge && !m.av" aria-hidden="true">{{ initial(plain(m.who || friend.nick)) }}</span><span class="who-name" :class="{ 'can-jump': canJump(m) }" :role="canJump(m) ? 'button' : null" :tabindex="canJump(m) ? 0 : null" :aria-label="canJump(m) ? jumpLabel(m) : null" @click="onSpk(m, $event)" @keydown.enter="onSpk(m, $event)" @keydown.space="onSpk(m, $event)">{{ plain(m.who || friend.nick) }}</span><span class="who-dev" v-if="noticeDevOf(m, isNotice)"> · {{ plain(noticeDevOf(m, isNotice)) }}</span><span class="who-badge" :class="'is-' + m.kind" v-if="m.badge && !(m.kind === 'ai' && m.av)">{{ m.badge }}</span></div>
              <div class="who" v-if="!isLine"><span class="spk-av" :class="'is-' + m.kind" v-if="m.badge && !m.av" aria-hidden="true">{{ initial(plain(m.who || friend.nick)) }}</span><template v-if="m.k === 'me'">{{ plain(me.nick) }}</template><span class="who-name" v-else :class="{ 'can-jump': canJump(m) }" :role="canJump(m) ? 'button' : null" :tabindex="canJump(m) ? 0 : null" :aria-label="canJump(m) ? jumpLabel(m) : null" @click="onSpk(m, $event)" @keydown.enter="onSpk(m, $event)" @keydown.space="onSpk(m, $event)">{{ plain(m.who || friend.nick) }}</span><span class="who-dev" v-if="noticeDevOf(m, isNotice)"> · {{ plain(noticeDevOf(m, isNotice)) }}</span><span class="who-badge" :class="'is-' + m.kind" v-if="m.badge && !(m.kind === 'ai' && m.av)">{{ m.badge }}</span>：<time>{{ fmt(m.t) }}</time><span class="from-dev" v-if="m.k === 'me' && m.from">從 {{ plain(m.from) }}</span><span class="voice-tag" v-if="m.k === 'me' && isVoiceMsg(m)" title="這則是通話中說的，辨識成文字後寄出">🎤 語音</span><span v-if="m.k === 'me' && msgTier(m) && msgTier(m) !== 'sent'" class="msg-st" :class="'st-' + msgTier(m)" :title="msgStatusTip(m)" :aria-label="msgStatusTip(m)">{{ msgTier(m) === 'delivered' ? '✓' : '✓✓' }}</span><span v-if="isRoom && m.k === 'me' && readLabel(m.rd)" class="read-n" :class="{ all: m.rd.n >= m.rd.total }" :title="readTitle(m.rd)">{{ readLabel(m.rd) }}</span>
                <button v-if="spk && m.k === 'them' && m.text" class="spk" :class="{ on: speaking(m, i) }" type="button" @click="speak(m, i)" :aria-label="speakTip(m, i)" :title="speakTip(m, i)">
                  <svg v-if="!speaking(m, i)" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 9.5v5h3.6L12 18.5v-13L7.6 9.5z" fill="currentColor"/><path d="M15 9.2a4 4 0 0 1 0 5.6M17.4 6.8a7.4 7.4 0 0 1 0 10.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
                  <svg v-else viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>
                </button>
              </div>
              <div class="m-dev" v-if="m.dev && !noticeDevOf(m, isNotice)">{{ plain(m.dev) }}</div>
              <button v-if="msgQuote(m)" class="quote" type="button" @click="jumpTo(m, i)" :title="'跳到原訊息：' + plain(msgQuote(m).excerpt)"><b>{{ plain(msgQuote(m).author) }}</b><span>{{ plain(msgQuote(m).excerpt) }}</span></button>
              <div class="l-line" v-if="isLine">
                <div class="l-meta">
                  <span class="l-st" v-if="sentStateText(m, isRoom)" :class="[isRoom ? 'l-rd' : 'st-' + msgTier(m), { all: isRoom && m.rd && m.rd.n >= m.rd.total }]" :title="isRoom ? readTitle(m.rd) : msgStatusTip(m)" :aria-label="isRoom ? readLabel(m.rd) : msgStatusTip(m)">{{ sentStateText(m, isRoom) }}</span>
                  <span class="l-dev" v-if="m.k === 'me' && m.from">從 {{ plain(m.from) }}</span>
                  <span class="l-voice" v-if="m.k === 'me' && isVoiceMsg(m)" title="這則是通話中說的，辨識成文字後寄出">🎤 語音</span>
                  <time class="l-time">{{ clockLabel(m.t) }}</time>
                  <button v-if="spk && m.k === 'them' && m.text" class="spk" :class="{ on: speaking(m, i) }" type="button" @click="speak(m, i)" :aria-label="speakTip(m, i)" :title="speakTip(m, i)">
                    <svg v-if="!speaking(m, i)" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 9.5v5h3.6L12 18.5v-13L7.6 9.5z" fill="currentColor"/><path d="M15 9.2a4 4 0 0 1 0 5.6M17.4 6.8a7.4 7.4 0 0 1 0 10.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
                    <svg v-else viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>
                  </button>
                </div>
                <div class="m-body" :class="['tone-' + lay(m.k).tone, 'md-on']" v-if="shownBody(m).text" v-html="bodyHtml(shownBody(m).text)" @click="onBodyClick" @keydown.enter="onRefKey" @keydown.space="onRefKey" @pointerdown="onRefDown" @pointermove="onRefMove" @pointerup="onRefUp" @pointercancel="onRefUp" @contextmenu="onRefMenu"></div>
              </div>
              <div class="m-body" :class="['tone-' + lay(m.k).tone, 'md-on']" v-if="!isLine && shownBody(m).text" v-html="bodyHtml(shownBody(m).text)" @click="onBodyClick" @keydown.enter="onRefKey" @keydown.space="onRefKey" @pointerdown="onRefDown" @pointermove="onRefMove" @pointerup="onRefUp" @pointercancel="onRefUp" @contextmenu="onRefMenu"></div>
              <div class="dup-act" v-if="shownBody(m).dup.length" aria-label="關掉重複的視窗">
                <button v-for="w in shownBody(m).dup" :key="w.pid" class="dup-close" type="button" :disabled="dupPressed(m, i) || displayOnly" @click="closeDup(m, i, w)" :title="dupCloseLabel(w.n)">{{ dupCloseLabel(w.n) }}</button>
              </div>
              <div class="m-act" v-if="canReply(m) || (m.wake && m.wake.length)">
                <button v-if="canReply(m)" class="reply-btn" type="button" @click="startReply(m, i)" aria-label="回覆這則訊息" title="回覆這則訊息">回覆</button>
                <div class="wake-tags" v-if="m.wake && m.wake.length" aria-label="叫醒順序"><template v-for="(w, wi) in m.wake" :key="wi"><span v-if="wi > 0 && !w.off && !m.wake[wi - 1].off" class="wake-arrow" aria-hidden="true">→</span><span class="wake-tag" :class="{ off: w.off, offline: w.offline }" :title="w.offline ? '目前離線，上線後會看到' : w.off ? '不通知' : ''">{{ w.label }}<small class="wake-off" v-if="w.offline">（離線）</small></span></template></div>
              </div>
              <div class="call-end-note" v-if="shownBody(m).ends">{{ CALL_END_NOTE }}</div>
              <div class="unanswered" v-if="m.k === 'me' && m.unanswered != null && !isAsn">{{ m.unanswered > 0 ? '超過 ' + m.unanswered + ' 分鐘未回' : '對方視窗已關閉，未回' }}</div>
              <div class="photos" v-if="m.photos && m.photos.length">
                <div class="att-grid" v-if="useGrid(imgsOf(m).length)" :style="{ '--gw': gridCellPx + 'px' }">
                  <att-photo v-for="p in imgsOf(m)" :key="p.id" :p="p" :state="picState(p)" :src="picSrc(p)" :box="picBox(p)" :cell="gridCellPx" :title="photoTitle(p)" :big-text="picBig(p)" :can-open="!!photoApi" @open="openPhoto(p)" @retry="wantInline(p, true)" @load="wantInline(p, true)"></att-photo>
                </div>
                <template v-else>
                  <div class="att" v-for="p in imgsOf(m)" :key="p.id">
                    <att-photo :p="p" :state="picState(p)" :src="picSrc(p)" :box="picBox(p)" :title="photoTitle(p)" :big-text="picBig(p)" :can-open="!!photoApi" @open="openPhoto(p)" @retry="wantInline(p, true)" @load="wantInline(p, true)"></att-photo>
                    <att-actions v-if="photoApi && picActs(p) !== 'none'" :items="attItems" :off="picActs(p) === 'off'" :note="picNote(p)" :label="'照片：' + p.name" @act="k => actPhoto(p, k)"></att-actions>
                  </div>
                </template>
                <template v-for="p in filesOf(m)" :key="p.id">
                  <button type="button" class="filecard" :class="{ gone: expired(p) }" :title="photoTitle(p)" :aria-label="'檔案：' + photoTitle(p) + (expired(p) ? '（已過期）' : '，點一下下載並另存')" :disabled="expired(p) || !photoApi" @click="openPhoto(p)">
                    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path d="M6 2.5h8.5L19 7v14.5H6z" fill="#fff" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><path d="M14.5 2.5V7H19" fill="none" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/></svg>
                    <span class="fc-text"><span class="fc-name">{{ p.name }}</span><span class="fc-sub">{{ expired(p) ? '已過期，檔案已刪除' : formatBytes(p.bytes) + '　點一下下載並另存' }}</span></span>
                  </button>
                </template>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
  <div class="compose-row" :class="{ 'is-term': mSwitch && remoteShown }" v-if="!isNotice">
    <div class="compose-main" :class="{ 'lc-typing': lcTyping, 'lc-row': lineRow }">
      <div class="toolbar" :class="{ 'mc-open': plusOpen, 'mc-has-dict': showDictBtn }" @click="onToolbarClick" @keydown.esc="plusOpen = false">
        <span class="tool-group" v-show="!termCompose">
          <button class="tool icon" type="button" @click="pickerOpen = !pickerOpen" :aria-expanded="pickerOpen" aria-label="表情符號" title="表情符號">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#ffd84a" stroke="#b58a00"/><circle cx="8.6" cy="9.6" r="1.4" fill="#5a3b00"/><circle cx="15.4" cy="9.6" r="1.4" fill="#5a3b00"/><path d="M7.2 14c1.2 2.6 3 3.6 4.8 3.6s3.6-1 4.8-3.6" fill="none" stroke="#5a3b00" stroke-width="1.6" stroke-linecap="round"/></svg>
            <line-icon name="emoji"></line-icon>
          </button>
        </span>
        <button class="tool icon call" type="button" v-if="showCallBtn && !displayOnly" @click="startCall" :disabled="callActive || dictPhase !== 'idle'" aria-label="通話" title="通話：用說的跟這位夥伴對話，回信會念出來" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6.6 3.5l2.4-.6 1.7 4.2-1.9 1.6a11.5 11.5 0 0 0 5.5 5.5l1.6-1.9 4.2 1.7-.6 2.4a2.6 2.6 0 0 1-2.6 2C10.1 18.4 5.6 13.9 4.6 6.1a2.6 2.6 0 0 1 2-2.6z" fill="#2f9a45" stroke="#1f6b2f" stroke-width="1.2" stroke-linejoin="round"/></svg>
          <line-icon name="call"></line-icon>
        </button>
        <button class="tool icon dict" :class="{ rec: dictPhase === 'listening', busy: dictPhase === 'starting' }" type="button" v-if="showDictBtn" @click="dictClick" :disabled="callActive" :aria-pressed="dictPhase === 'listening'" aria-label="語音輸入" :title="dictTip">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.7v3M8.6 20.7h6.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
          <line-icon name="dict"></line-icon>
          <span class="dict-state" v-if="dictLabel">{{ dictLabel }}</span>
        </button>
        <button class="tool icon" type="button" v-if="!isRoom" @click="nudge" :disabled="nudgeCooling" aria-label="傳送震動" title="傳送震動" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="8.2" y="4.5" width="7.6" height="15" rx="1.8" fill="#dfeaf6" stroke="#4a5d73" stroke-width="1.4"/><circle cx="12" cy="16.6" r="1" fill="#4a5d73"/><path d="M4.6 8.5l-2 3.5 2 3.5M19.4 8.5l2 3.5-2 3.5" fill="none" stroke="#d9302b" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <line-icon name="nudge"></line-icon>
        </button>
        <button class="tool icon" type="button" @click="fileEl && fileEl.click()" :disabled="photoBusy" aria-label="傳照片" title="傳照片（一次可以選多張，最多 10 張；也可以直接貼上圖片）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" fill="#e8f3ff" stroke="#4a5d73" stroke-width="1.4"/><circle cx="8.5" cy="10" r="1.7" fill="#f2b632"/><path d="M4.5 17l4.6-4.4 3.2 3 2.6-2.4 4.6 3.8" fill="none" stroke="#2f7d3c" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <line-icon name="photo"></line-icon>
        </button>
        <input ref="fileEl" type="file" accept="image/*" multiple hidden @change="pickPhoto" aria-hidden="true" tabindex="-1">
        <button class="tool icon cam" type="button" v-if="camera" @click="openCamera" :disabled="photoBusy" aria-label="拍照" title="拍照傳出（開手機的相機）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 7.5h3.2l1.5-2.4h6.6l1.5 2.4H20a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z" fill="#e8f3ff" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.6" fill="#fff" stroke="#2f7d3c" stroke-width="1.6"/></svg>
          <line-icon name="camera"></line-icon>
        </button>
        <input ref="camEl" v-if="camera" type="file" accept="image/*" capture="environment" hidden @change="pickCamera" @cancel="cameraMissed" aria-hidden="true" tabindex="-1">
        <button class="tool icon" type="button" @click="docEl && docEl.click()" :disabled="photoBusy" aria-label="傳送檔案" title="傳送檔案（pdf、txt、md、json、csv、zip、docx、xlsx、pptx，單檔 25 MB 內；一次可以選多個）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 2.5h8.5L19 7v14.5H6z" fill="#fff" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><path d="M14.5 2.5V7H19" fill="none" stroke="#4a5d73" stroke-width="1.4" stroke-linejoin="round"/><path d="M9 12h7M9 15.5h7" stroke="#2f7d3c" stroke-width="1.5" stroke-linecap="round"/></svg>
          <line-icon name="file"></line-icon>
        </button>
        <input ref="docEl" type="file" :accept="FILE_ACCEPT + ',image/*'" multiple hidden @change="pickPhoto" aria-hidden="true" tabindex="-1">
        <button class="tool icon" type="button" v-if="shotApi && shotOk" @click="startShot" :disabled="photoBusy || !!annot" aria-label="截圖" title="截圖（框選螢幕任一區域，可畫筆標註後傳送）" v-show="!termCompose">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 3v14h14M3 7h14v14" fill="none" stroke="#4a5d73" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 14l4-4" stroke="#d9302b" stroke-width="1.8" stroke-linecap="round"/></svg>
          <line-icon name="shot"></line-icon>
        </button>
        <button class="tool icon mic" :class="{ rec: voice && voice.state.mic.phase === 'recording', busy: voice && (voice.state.mic.phase === 'recognizing' || voice.state.mic.phase === 'starting') }" type="button" v-if="voice" @click="micClick" :aria-label="micTip" :aria-pressed="voice.state.mic.phase === 'recording'" :title="micTip">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.7v3M8.6 20.7h6.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
          <line-icon name="mic"></line-icon>
        </button>
        <!-- 對話／終端切換（手機）：一顆、放在這排最後面；字與圖示寫按了會去哪裡，不做選中樣式；沒有終端可看的夥伴不顯示 -->
        <button class="tool icon m-sw m-term-switch" type="button" v-if="mSwitch" :aria-label="mToggle.label" :title="mToggle.label" @click="remoteShown ? showMsgs() : showTerm()"><img :src="mToggle.icon" alt="" width="22" height="22"><line-icon :name="mToggle.line" :size="22"></line-icon></button>
        <div class="picker" v-if="pickerOpen && (!isLine || plusOpen || lineRow)" role="menu">
          <button v-for="[code, icon] in EMO" :key="code" type="button" :title="code" @click="insertEmo(code)" role="menuitem">{{ icon }}</button>
        </div>
      </div>
      <div class="voice-install" v-if="voice && voice.state.install.needed" role="alert">
        <span v-if="!voice.state.install.busy">語音輸入在這台電腦上辨識，聲音不會上傳。第一次使用要先下載辨識引擎與語音模型（約 200 MB，只下載一次）。</span>
        <span v-else>{{ voice.state.install.text }}</span>
        <asn-actions>
          <asn-button :disabled="voice.state.install.busy" @click="voice.dismissInstall()">取消</asn-button>
          <asn-button level="primary" :disabled="voice.state.install.busy" @click="voice.installStt()">下載</asn-button>
        </asn-actions>
      </div>
      <div class="reply-bar" v-if="replying"><span class="reply-bar-text"><b>回覆 {{ plain(replying.author) }}</b>：{{ plain(replying.excerpt) }}</span><button class="reply-bar-x" type="button" @click="cancelReply" aria-label="取消回覆" title="取消回覆">✕</button></div>
      <form class="composer" @submit.prevent="send">
        <ul class="mention-menu" ref="menuEl" v-if="mention" role="listbox" aria-label="選擇要點名的成員" @scroll.passive="syncMore">
          <li v-for="(o, i) in mention.options" :key="o.label"><button type="button" role="option" :class="{ on: i === mention.idx }" :aria-selected="i === mention.idx" @mousedown.prevent @click="pickMention(o)"><span class="mention-name">{{ o.label }}</span><small class="who-badge" :class="'is-' + o.kind">{{ o.badge }}</small></button></li>
          <li class="mention-more" v-if="mentionMore" aria-hidden="true">{{ MENTION_MORE_HINT }} ▾</li>
        </ul>
        <!-- 現代外觀的單列膠囊（#1421 B2）：「＋」開上方那排工具、語音輸入放右邊（手機的 dict 或電腦的 mic，擇一）；復古 Aero 下這幾顆整個不顯示 -->
        <button class="mc-plus" type="button" @click="plusOpen = !plusOpen" @keydown.esc="plusOpen = false" :aria-expanded="plusOpen" aria-label="附件與更多" title="附件與更多" v-show="!termCompose">
          <line-icon name="plus"></line-icon>
        </button>
        <!-- LINE 外觀（#1449 第三張）：「＋」旁攤開一顆圖片鈕（同一個選檔 input 與 pickPhoto），表情鈕放在輸入框內右側（同一個 pickerOpen）；其他外觀不輸出 -->
        <button class="lc-more" type="button" v-if="isLine" @mousedown.prevent @click="openLcTools" aria-label="展開附件與更多" title="展開附件與更多" v-show="!termCompose"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9.5 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button class="lc-photo" type="button" v-if="isLine" @click="fileEl && fileEl.click()" :disabled="photoBusy" aria-label="傳照片" title="傳照片（也可以直接貼上圖片）" v-show="!termCompose"><line-icon name="photo"></line-icon></button>
        <textarea ref="composeEl" v-model="draft" @focus="onComposeFocus" @blur="onComposeBlur" @input="onDraftInput" @click="onDraftInput" @keydown="onComposeKey" @keydown.enter.exact="onEnter" @paste="onPaste" :placeholder="composeHint" :title="composeTitle || undefined" aria-label="輸入訊息" :disabled="composeLocked"></textarea>
        <button class="lc-emo" type="button" v-if="isLine" @click="plusOpen = false; pickerOpen = !pickerOpen" :aria-expanded="pickerOpen" :disabled="displayOnly" aria-label="表情符號" title="表情符號" v-show="!termCompose"><line-icon name="emoji"></line-icon></button>
        <div class="picker lc-picker" v-if="isLine && !lineRow && pickerOpen && !plusOpen" role="menu">
          <button v-for="[code, icon] in EMO" :key="code" type="button" :title="code" @click="insertEmo(code)" role="menuitem">{{ icon }}</button>
        </div>
        <button class="mc-dict" :class="{ rec: dictPhase === 'listening', busy: dictPhase === 'starting' }" type="button" v-if="showDictBtn" @click="dictClick" :disabled="callActive" :aria-pressed="dictPhase === 'listening'" aria-label="語音輸入" :title="dictTip">
          <line-icon name="dict"></line-icon>
          <span class="dict-state" v-if="dictLabel">{{ dictLabel }}</span>
        </button>
        <button class="mc-dict mc-mic" :class="{ rec: voice && voice.state.mic.phase === 'recording', busy: voice && (voice.state.mic.phase === 'recognizing' || voice.state.mic.phase === 'starting') }" type="button" v-if="voice && !showDictBtn" @click="micClick" :aria-label="micTip" :aria-pressed="voice.state.mic.phase === 'recording'" :title="micTip">
          <line-icon name="mic"></line-icon>
        </button>
        <button class="aero-btn" type="submit" :aria-label="sendLabel" :disabled="composeLocked || !draft.trim()">{{ sendLabel }}</button>
      </form>
    </div>
  </div>
  </div>
  <aside class="dp-side" v-if="sideCol" :class="'dp-side-' + side">
    <div class="dp-side-stack" v-show="!collapsed">
      <div class="dp-grp">
        <asn-avatar size="xl" :src="friendAv" :friend="isRoom ? null : friend" :status="friend.status" :hue="friend.hue"></asn-avatar>
        <button class="dp-fold-bar" type="button" @click="$emit('toggle-dp')" :disabled="foldLocked" :aria-label="foldTip" :aria-expanded="!collapsed" :title="foldTip">{{ barArrow }}</button>
      </div>
      <div class="dp-grp">
        <div class="dp xl" :class="'st-' + me.status" :style="{ '--h': 205 }"><span><img :src="meAv" alt=""></span></div>
        <button class="dp-fold-bar" type="button" @click="$emit('toggle-dp')" :disabled="foldLocked" :aria-label="foldTip" :aria-expanded="!collapsed" :title="foldTip">{{ barArrow }}</button>
      </div>
    </div>
    <button class="dp-fold-strip" type="button" v-if="collapsed" @click="$emit('toggle-dp')" :disabled="foldLocked" :aria-label="foldTip" :aria-expanded="false" :title="foldTip">{{ barArrow }}</button>
  </aside>
  </div>
  <div class="typing" :class="barClass" role="status" @pointerenter="opHold" @pointerleave="opRelease" @pointerdown="opPressHold" @pointerup="opPressRelease" @pointercancel="opPressRelease">
    <template v-if="remoteBar && remoteBar.level === 'danger'">{{ remoteBar.text }}<button v-if="remoteBar.stoppable" class="aero-btn" type="button" @click="stopTyping">{{ INPUT_TEXT.stop }}</button><span class="typing-extra" v-if="voiceNote"> {{ voiceNote }}</span><span class="typing-extra" v-if="opLine"> {{ opLine.text }}</span></template>
    <template v-else-if="voiceNote">{{ voiceNote }}<span class="typing-extra" v-if="opLine"> {{ opLine.text }}</span></template>
    <template v-else-if="barFirst">{{ remoteBar.text }}<button v-if="remoteBar.restartable" class="aero-btn" type="button" @click="restartView">{{ GRACE_AGAIN_LABEL }}</button><span class="typing-extra" v-if="opLine"> {{ opLine.text }}</span></template>
    <template v-else-if="photoMsg && savedHere">{{ photoMsg }}<button class="aero-btn" type="button" @click="revealSaved">開啟資料夾</button></template>
    <template v-else-if="opLine">{{ opLine.text }}</template>
    <template v-else-if="remoteBar">{{ remoteBar.text }}</template>
    <template v-else-if="jumpNote">{{ jumpNote }}</template>
    <template v-else-if="photoMsg">{{ photoMsg }}<button v-if="savedHere" class="aero-btn" type="button" @click="revealSaved">開啟資料夾</button></template>
    <template v-else-if="showWaiting">✎ 已送出，等對方回信…</template>
    <template v-else-if="friend.lastAt">上次接收訊息是 {{ fmtDate(friend.lastAt) }}</template>
  </div>
  <teleport to="body" :disabled="!callApi">
    <call-view v-if="callActive" :state="call.state" :name="plain(friend.nick)" :avatar="friendAv" :hue="friend.hue" :status="friend.status" :phase-text="callApi && callApi.phaseText" @hangup="hangUp" @mute="call.toggleMute()"></call-view>
  </teleport>
  <teleport to="body" v-if="annot"><annotator :blob="annot.blob" :caption="draft.trim()" :busy="annot.busy" :message="annot.msg" @done="annotDone" @cancel="annotCancel"></annotator></teleport>
  <teleport to="body" v-if="viewer">
  <div class="photo-viewer" :class="{ 'pv-multi': viewer.total > 1 }" @click.self="closeViewer" @keydown.esc="closeViewer" role="dialog" aria-modal="true" aria-label="放大看照片">
    <div class="pv-bar">
      <div class="pv-meta">
        <span class="pv-name" :title="viewer.title">{{ viewer.who || viewer.title }}</span>
        <span class="pv-sub" v-if="viewer.at">{{ viewer.at }}</span>
      </div>
      <span class="pv-count" v-if="viewer.total > 1" role="status">第 {{ viewer.n }}／{{ viewer.total }} 張</span>
      <button class="aero-btn pv-btn pv-save" type="button" @click="saveViewer" :disabled="viewer.busy || !viewer.src" aria-label="另存" title="另存">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><defs><linearGradient id="pvgb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ec5f2"/><stop offset="1" stop-color="#2f78bd"/></linearGradient></defs><circle cx="12" cy="12" r="10" fill="url(#pvgb)" stroke="#245f96" stroke-width="1.2"/><path d="M12 6.2v7.4M8.6 10.6l3.4 3.4 3.4-3.4M7.4 17h9.2" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <line-icon name="save" :size="22"></line-icon>
      </button>
      <button class="aero-btn pv-btn pv-close" type="button" @click="closeViewer" aria-label="關閉" title="關閉（Esc）">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><defs><linearGradient id="pvgr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f09a90"/><stop offset="1" stop-color="#c0392b"/></linearGradient></defs><circle cx="12" cy="12" r="10" fill="url(#pvgr)" stroke="#8c2a20" stroke-width="1.2"/><path d="M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>
        <line-icon name="x" :size="22"></line-icon>
      </button>
    </div>
    <div class="pv-body" @click.self="closeViewer" @pointerdown="swipeDown" @pointerup="swipeUp" @pointercancel="swipeCancel">
      <img v-if="viewer.src" class="pv-img" :class="{ zoomed: zoom.s > 1 }" :style="pvStyle" :src="viewer.src" :alt="viewer.title" draggable="false" title="滾輪或雙指縮放，放大後可以拖曳；雙擊放大或還原" @wheel="zoomer.onWheel" @dblclick="zoomer.onDblClick" @pointerdown="zoomer.onPointerDown" @pointermove="zoomer.onPointerMove" @pointerup="zoomer.onPointerUp" @pointercancel="zoomer.onPointerUp">
      <img v-else-if="viewer.thumb" class="pv-thumb" :src="viewer.thumb" alt="">
      <div class="pv-msg" v-if="viewer.msg" role="status">{{ viewer.msg }}<button v-if="viewer.saved" class="aero-btn" type="button" @click="revealSaved">開啟資料夾</button></div>
    </div>
    <button class="pv-nav pv-prev" type="button" v-if="viewer.total > 1" :disabled="viewer.n <= 1" @click="stepViewer(-1)" aria-label="上一張" title="上一張（←）">
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><defs><linearGradient id="pvgb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ec5f2"/><stop offset="1" stop-color="#2f78bd"/></linearGradient></defs><circle cx="12" cy="12" r="10.5" fill="url(#pvgb)" stroke="#245f96" stroke-width="1.2"/><path d="M14 7.5L9.5 12l4.5 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <line-icon name="prev" :size="26"></line-icon>
    </button>
    <button class="pv-nav pv-next" type="button" v-if="viewer.total > 1" :disabled="viewer.n >= viewer.total" @click="stepViewer(1)" aria-label="下一張" title="下一張（→）">
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><defs><linearGradient id="pvgb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8ec5f2"/><stop offset="1" stop-color="#2f78bd"/></linearGradient></defs><circle cx="12" cy="12" r="10.5" fill="url(#pvgb)" stroke="#245f96" stroke-width="1.2"/><path d="M10 7.5l4.5 4.5-4.5 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <line-icon name="next" :size="26"></line-icon>
    </button>
  </div>
  </teleport>
</div>
<div class="pane" v-else><div class="empty-chat">找不到這位朋友。</div></div>`,
}
