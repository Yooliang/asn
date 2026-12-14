// 對話區（setup 前段）：草稿與「＋」選單、夥伴操作進度、終端畫面、看別台電腦的畫面。
// 從 chatpane.mjs 的 setup() 切出來的一段組合函式（#2479 清債，只搬不改）：照原順序被 setup() 呼叫，要用的東西由外面傳進來、做出來的東西回傳。
import { hasSideCol } from '../../roster/merge.mjs'
import { canOfferConsole, groupMenuItems, opsMenuItems, sameFriend } from '../actionbar.mjs'
import { REMOTE_LABEL, REMOTE_TIP, askRemote, remoteEntry, useScreenGrant } from '../../term/term-remote.mjs'
import { TYPING_ENDED_TEXT, createGrace } from '../../term/term-grace.mjs'
import { INPUT_TEXT } from '../../term/term-remote-input.mjs'
import { viewedIdsOf } from '../../term/term-viewed.mjs'
import {
  STUCK_POLL_MS, createWaitPoll, askTermService, mTermToggle, nextTermState, restoreTop, scrollMemo,
  createReprobe, stuckCodeOf, stuckNote, termBaseOk, termEntry
} from '../../term/term-entry.mjs'
import { isAsnWindow, showsWaiting } from '../../roster/roster.mjs'
import { isBackgroundPartner } from '../../partner/partner-ops.mjs'
import { BAR_PRIORITY } from '../../status/bar-status.mjs'
import { usePerChatDraft } from '../draft-store.mjs'

const { ref, watch, onBeforeUnmount, computed, onMounted, nextTick } = Vue

export function usePaneTerm({ props, emit, bar, say }) {
    const { draft, draftKey, drafts } = usePerChatDraft(() => props.friend)
    const pickerOpen = ref(false), nudgeCooling = ref(false)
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
    let reprobeTerm = () => {}
    const onOpRecord = e => { emit('bar-record', e); if (e?.op === 'model' && e?.tone === 'ok' && (!e.friendId || e.friendId === props.friend?.id)) reprobeTerm() }
    const opLine = computed(() => {
      if (props.opNote) return props.opNote
      const n = barNote.value
      return n && n.friendId === props.friend?.id ? n.b : null
    })
    // 滑鼠停在條上、手指按著：條上的倒數暫停，夥伴操作自己的倒數（成功 4 秒）也一起暫停
    const opHold = () => { bar.hold(); if (props.opNote) emit('op-hold'); else barNote.value?.hold?.() }
    const opRelease = () => { bar.release(); if (props.opNote) emit('op-release'); else barNote.value?.release?.() }
    // 指標事件：滑鼠進出、觸控／手寫筆按下放開都走同一組（觸控螢幕的電腦可能只有模擬的 mouseenter、沒有 mouseleave）；
    // 滑鼠按下放開不動倒數（滑鼠還停在列上）。
    const opPressHold = e => { if (e?.pointerType !== 'mouse') opHold() }
    const opPressRelease = e => { if (e?.pointerType !== 'mouse') opRelease() }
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
    // 還沒進到對話的夥伴（awaiting）由對話裡的選項框講（asn#2439）；這一行只給名單看不出在等、框出不來的離線卡住
    const stuckNoteText = computed(() => (props.friend?.status === 'offline' ? stuckNote(stuckCode.value, canTermView.value) : ''))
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
    const waitPoll = createWaitPoll({ probe: () => probeTerm() })
    const reprobe = createReprobe({ probe: () => probeTerm() })
    reprobeTerm = () => reprobe.start()
    watch(() => props.friend?.id, () => reprobe.stop())
    onBeforeUnmount(() => reprobe.stop())
    watch(() => [termInService.value, termBase.value, termPartnerId.value, props.active, props.friend?.id].join('\n'), () => waitPoll.sync(props.active === true && termBase.value && termPartnerId.value !== '' && termInService.value !== 'ok'), { immediate: true })
    onBeforeUnmount(() => waitPoll.stop())
    // 看別台電腦上的夥伴（#597）：那台在本人帳號底下、這台能發起才有入口，同樣放在第 2 格
    const remoteAvail = ref(null)
    // 背景夥伴（內建通道的 Gemini、Grok）沒有終端畫面：看畫面入口、打字列、「送進終端」都不給（#2354）
    const canRemote = computed(() => !canTermView.value && !isBackgroundPartner(props.friend) && remoteEntry({ api: props.remoteViewApi, friend: props.friend, selfNode: props.selfNode, avail: remoteAvail.value }))
    const remoteOn = ref(false)
    const remoteShown = computed(() => remoteOn.value && canRemote.value)
    // 打字（0.2.10）：在看畫面時才有，按了換成可以打字的畫面；關掉看畫面就一起收掉
    const remoteTyping = ref(false)
    // 電腦版看／打字別台畫面的狀態：放在視窗最下面的狀態列（.typing），不在終端上方；手機也一樣（0.2.17），共用同一個 remoteBarState。
    // 畫面上的字只走底部條的固定函式（打字送不出去的紅字最優先、其他提示次之、純資訊最低）；來源說「沒了」就撤回。
    // 條上沒有鈕：要結束打字或重新看，都用現有的「終端」切換（電腦＝功能列，手機＝對話頁的訊息／終端切換），切換會結束打字與觀看
    // remoteBar 只剩資料（哪一邊在說、看畫面是不是因離開太久而結束），給輸入框判斷「現在能不能直接打字」，不再畫在畫面上
    const remoteBar = ref(null), rinEl = ref(null)
    const setRemoteBar = (src, s) => {
      const key = 'remote:' + src
      if (!s) { if (remoteBar.value?.src === src) remoteBar.value = null; bar.withdraw(key); return }
      remoteBar.value = { src, restartable: s.restartable === true }
      // tail：一行放不下時不截的固定尾巴（等待中快到期的「・1 分鐘後結束」），只截前面的字；正在打字時這一條不寫字（#2762），紅字只剩打字送不出去
      say({ key, text: s.text, tail: s.tail, tone: s.level, priority: s.level === 'danger' ? BAR_PRIORITY.remoteTyping : s.level === 'info' ? BAR_PRIORITY.remoteInfo : BAR_PRIORITY.remoteHint, seconds: 0, record: false })
    }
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
    // 打字中離開分頁：打字結束，切回來停在「已結束打字」，不自動重新發起（要本人用「終端」切換關掉再打開，不替本人去打擾對方）
    const typingEndedNote = ref('')
    // #1647：送出後、對方允許前，保留原本的畫面疊一行等待；對方不允許或逾時就自動回到只能看、寫明原因（字由 unsent 放回輸入框）
    const inputPhase = ref('')
    const onInputRefused = reason => { remoteTyping.value = false; typingEndedNote.value = INPUT_TEXT.refused(reason) }
    watch(typingShown, on => { if (!on) inputPhase.value = '' })
    watch(remoteTyping, on => { if (on) typingEndedNote.value = '' })
    watch(remoteLive, a => {
      if (props.viewActive !== null) { if (!a) { remoteOn.value = false; remoteTyping.value = false } return }   // 手機：打字一起結束，回來不自動重新開始打字
      if (!a) { if (remoteTyping.value) { typingEndedNote.value = TYPING_ENDED_TEXT; remoteTyping.value = false } else if (remoteShown.value) graceView.leave(); return }
      if (graceView.back() === 'kept') nextTick(() => rvEl.value?.refit?.())
    })
    const mSwitch = computed(() => props.noBar && canRemote.value)
    const mToggle = computed(() => mTermToggle(remoteShown.value))
    const showMsgs = () => { remoteOn.value = false }
    useScreenGrant({ api: () => props.remoteViewApi, shown: remoteShown, friendId: () => props.friend?.id })
    watch(remoteShown, on => { if (!on) { remoteBar.value = null; bar.withdraw('remote:view'); bar.withdraw('remote:input'); typingEndedNote.value = ''; graceView.cancel() } })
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
    // 別台正連到這位夥伴的終端時，本人在這台按「終端」切過來＝接手：結束那些連線（底部的紅字跟著撤回）。只看「切到終端」這一下：
    // 別台連進來時本機終端本來就開著，不踢本人（#597：被連的這台一定要看得到畫面），要結束就切走再切回來
    watch(termViewOn, on => { if (on) for (const id of viewedIdsOf(props.beingViewed, termPartnerId.value)) emit('viewed-stop', id) })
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
    return {
      draft, draftKey, drafts, pickerOpen, nudgeCooling, plusOpen, onToolbarClick, replying, msgsEl, composeEl, onOpNote, onOpRecord, opLine,
      opHold, opRelease, opPressHold, opPressRelease, isRoom, opsItems, groupItems, pickMenu, isAsn,
      termViewName, termPartnerId, termEntryView, canTermView, stuckNoteText, termViewOn, termShown, canRemote,
      remoteOn, remoteShown, remoteTyping, remoteBar, rinEl, setRemoteBar, canRemoteInput,
      typingShown, paneTermShown, remoteLive, rvEl, typingEndedNote, inputPhase, onInputRefused,
      mSwitch, mToggle, showMsgs, showTerm, termBar, toggleTerm, showWaiting, sideCol
    }
}
