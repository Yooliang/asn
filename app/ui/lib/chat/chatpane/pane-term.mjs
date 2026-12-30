// 對話區（setup 前段）：草稿與「＋」選單、夥伴操作進度、終端畫面、看別台電腦的畫面。
// 從 chatpane.mjs 的 setup() 切出來的一段組合函式（#2479 清債，只搬不改）：照原順序被 setup() 呼叫，要用的東西由外面傳進來、做出來的東西回傳。
import { hasSideCol } from '../../roster/merge.mjs'
import { canOfferConsole, groupMenuItems, opsMenuItems, sameFriend } from '../actionbar.mjs'
import { REMOTE_LABEL, REMOTE_TIP, askRemoteWhy, remoteEntry, useScreenGrant } from '../../term/term-remote.mjs'
import { TYPING_ENDED_TEXT, createGrace } from '../../term/term-grace.mjs'
import { INPUT_TEXT } from '../../term/term-remote-input.mjs'
import { viewedIdsOf } from '../../term/term-viewed.mjs'
import {
  STUCK_POLL_MS, createWaitPoll, askTermService, mTermToggle, nextTermState, restoreTop, scrollMemo,
  createReprobe, stuckCodeOf, termBaseOk, termEntry
} from '../../term/term-entry.mjs'
import { isAsnWindow, showsWaiting } from '../../roster/roster.mjs'
import { isBackgroundPartner } from '../../partner/partner-ops.mjs'
import { usePerChatDraft } from '../draft-store.mjs'
import { t } from '../../i18n/t.mjs'

const { ref, watch, onBeforeUnmount, computed, onMounted, nextTick } = Vue

const REMOTE_ROW = Object.freeze({ danger: 'remote_danger', info: 'remote_info', ask: 'remote_ask', warn: 'remote_warn' })

export function usePaneTerm({ props, emit, bar, tell, untell }) {
    const { draft, draftKey, drafts, replying } = usePerChatDraft(() => props.friend)
    const pickerOpen = ref(false), nudgeCooling = ref(false)
    const plusOpen = ref(false)
    function onToolbarClick(ev) {
      const b = ev.target && ev.target.closest && ev.target.closest('.tool')
      if (b && !b.closest('.tool-group')) plusOpen.value = false
    }
    const inCompose = t => Boolean(composeEl.value?.closest('.compose-main')?.contains(t))
    function shutOn(open, type, hit) {
      const on = ev => { if (hit(ev)) open.value = false }
      const off = () => document.removeEventListener(type, on, true)
      watch(open, v => { off(); if (v) document.addEventListener(type, on, true) })
      onBeforeUnmount(off)
    }
    shutOn(plusOpen, 'pointerdown', ({ target: t }) => !(inCompose(t) && t.closest?.('.mc-plus, .toolbar')))
    watch(plusOpen, v => { if (!v) pickerOpen.value = false }, { flush: 'sync' })
    shutOn(pickerOpen, 'pointerdown', ({ target: t }) => !inCompose(t))
    shutOn(pickerOpen, 'keydown', ev => {
      if (ev.key !== 'Escape' || ev.isComposing) return false
      ev.preventDefault()
      ev.stopPropagation()
      if (document.activeElement?.closest('.picker')) composeEl.value?.focus()
      return true
    })
    const msgsEl = ref(null), composeEl = ref(null)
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
    const opsItems = computed(() => (props.groupMenu ? opsMenuItems(props.friend) : []))
    const groupItems = computed(() => (props.groupMenu ? groupMenuItems(props.friend) : []))
    const pickMenu = op => emit('group-menu', op)
    const isAsn = computed(() => isAsnWindow(props.friend))
    const stuckCode = ref('')
    const termBase = computed(() => termBaseOk({ hasApi: !!props.termViewApi, canOffer: canOfferConsole(props.friend, props.selfNode), status: props.friend?.status, stuck: stuckCode.value }))
    const termViewName = computed(() => props.friend?.awaitName || props.friend?.agent || props.friend?.nick || '')
    const termPartnerId = computed(() => props.friend?.partnerId || '')
    const termInService = ref(null)
    const termEntryView = computed(() => termEntry(termBase.value, termInService.value))
    const canTermView = computed(() => termEntryView.value.term)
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
    const remoteAvail = ref(null), remoteWhy = ref('')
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
      if (!s) { if (remoteBar.value?.src === src) remoteBar.value = null; untell('remote_info', { id: src }); return }
      remoteBar.value = { src, restartable: s.restartable === true }
      tell(REMOTE_ROW[s.level] ?? 'remote_warn', { text: s.text }, { id: src, tail: s.tail })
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
    const mSwitch = computed(() => props.noBar && (canRemote.value || viewWhy.value !== ''))
    const mToggle = computed(() => ({ ...mTermToggle(remoteShown.value), off: viewWhy.value }))
    const showMsgs = () => { remoteOn.value = false }
    useScreenGrant({ api: () => props.remoteViewApi, shown: remoteShown, friendId: () => props.friend?.id })
    watch(remoteShown, on => { if (!on) { remoteBar.value = null; untell('remote_info', { id: 'view' }); untell('remote_info', { id: 'input' }); typingEndedNote.value = ''; graceView.cancel() } })
    onBeforeUnmount(() => graceView.cancel())
    const showTerm = () => { if (viewWhy.value) { toggleWhy(); return } remoteOn.value = true; remoteTyping.value = false }
    async function probeRemote() {
      const f = props.friend
      if (!props.remoteViewApi || !f?.node || f.node === props.selfNode || !remoteLive.value) return
      const { avail: r, why } = await askRemoteWhy(props.remoteViewApi, f.node)
      if (sameFriend(props.friend, f) && !(r === null && remoteOn.value)) remoteAvail.value = r
      if (sameFriend(props.friend, f)) remoteWhy.value = why
    }
    const viewWhy = computed(() => (remoteWhy.value && !isBackgroundPartner(props.friend) && props.friend?.pending !== true && props.friend?.status !== 'offline' ? remoteWhy.value : ''))
    let whyFor = ''
    const hideWhy = () => { if (whyFor) untell('remote_warn', { id: 'blocked', friendId: whyFor }); whyFor = '' }
    const toggleWhy = () => {
      if (whyFor) { hideWhy(); return }
      whyFor = props.friend?.id || ''
      tell('remote_warn', { text: viewWhy.value }, { id: 'blocked', friendId: whyFor })
    }
    watch(() => remoteShown.value && !props.remoteInputApi, on => {
      if (on) tell('remote_info', { text: t('view_start.look_only') }, { id: 'look' })
      else untell('remote_info', { id: 'look' })
    })
    watch(viewWhy, why => { if (!why) hideWhy() })
    const termBar = computed(() => (canRemote.value ? { ready: true, remote: true, on: remoteShown.value, label: REMOTE_LABEL, tip: REMOTE_TIP, ...(props.remoteInputApi ? {} : { lookOnly: true }) } : { ready: canTermView.value, on: termShown.value, stuck: props.friend?.status === 'offline' && Boolean(stuckCode.value), ...(viewWhy.value ? { why: viewWhy.value } : {}), waiting: termEntryView.value.waiting, note: termEntryView.value.note }))
    const toggleTerm = () => {
      if (canRemote.value) { remoteOn.value = !remoteOn.value; remoteTyping.value = false; return }
      if (viewWhy.value) { toggleWhy(); return }
      if (canTermView.value) termViewOn.value = !termViewOn.value
    }
    watch(() => props.friend?.id, () => { remoteOn.value = false; remoteAvail.value = null; remoteWhy.value = ''; void probeRemote() })
    watch(() => props.remoteViewApi?.seen?.(props.friend?.node) === true, on => { if (on && remoteAvail.value !== true) void probeRemote() })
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
      termViewName, termPartnerId, termEntryView, canTermView, termViewOn, termShown, canRemote,
      remoteOn, remoteShown, remoteTyping, remoteBar, rinEl, setRemoteBar, canRemoteInput,
      typingShown, paneTermShown, remoteLive, rvEl, typingEndedNote, inputPhase, onInputRefused,
      mSwitch, mToggle, showMsgs, showTerm, termBar, toggleTerm, showWaiting, sideCol
    }
}
