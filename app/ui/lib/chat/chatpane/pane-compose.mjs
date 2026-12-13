// 對話區（setup 中段）：輸入框狀態與版面旗標、往上捲載入更舊的信、送進終端、送出、@ 點名、訊息裡的編號、輸入框高度、震動。
// 從 chatpane.mjs 的 setup() 切出來的一段組合函式（#2479 清債，只搬不改）：照原順序被 setup() 呼叫，要用的東西由外面傳進來、做出來的東西回傳。
import { openLink } from '../../core/tauri.mjs'
import { renderMarkdown } from '../markdown.mjs'
import {
  SEND_LABEL, SEND_LABEL_TERM, TERM_SEND_BLOCKED, composeHintTitle, composePlaceholder, composeRemoteHint,
  composeTermHint, isTermComposeHint
} from '../compose.mjs'
import { BAR_PRIORITY } from '../../status/bar-status.mjs'
import { foldBarArrow, SIDE_FOLD_LOCK_TIP, isCollapsed, msgLayout, paneClasses, sideOf } from '../../roster/merge.mjs'
import { composeReply } from '../reply-quote.mjs'
import { applyMention, markMentions, mentionOptions, mentionQuery } from '../mention.mjs'
import { KEYS_TEXT, joinWrapped, findLoginUrls, findNumberedOptions, numberKeys, urlRowView } from '../../term/term-keys.mjs'
import { confirmKindOf, confirmNoteOf } from '../../notice/confirm-kind.mjs'
import { loginNote, warnKind } from '../../call/head-tone.mjs'
import { displayOnlyHint, isDisplayOnly, remoteComposeOn } from '../../partner/display-only.mjs'
import { keepScroll, olderNote, rearmed, wantsOlder } from '../scrollback.mjs'
import { composeFieldHeight, lineRows } from '../line-chat.mjs'
import { linkRefs, parseRepo, refRange } from '../msg-ref.mjs'
import { withCodeCopy } from '../copy-actions.mjs'
import { focusComposeNow } from './focus.mjs'
import { useFollowLatest } from '../follow-latest.mjs'

const { computed, ref, watch, nextTick, reactive, onBeforeUnmount, onMounted, onUpdated } = Vue

export function usePaneCompose({
  props, emit, draft, draftKey, drafts, pickerOpen, nudgeCooling, plusOpen, replying, msgsEl, composeEl, isRoom, termViewName,
  termShown, remoteShown, remoteTyping, remoteBar, rinEl, canRemoteInput, typingShown, typingEndedNote,
  inputPhase, say
}) {
    // 看別台的終端時（電腦版）：輸入框直接打進那個終端（#1288），提示字與按鈕字跟著換
    // 打字或觀看已經因為離開分頁而結束（可重新開始）時輸入框不代按重新開始、也不寄信（#3905）：字留在框裡，要重新開始或切回對話由本人用「終端」切換決定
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
    const termScreenShown = computed(() => termShown.value || remoteShown.value)
    const refuseTermSend = () => {
      console.info('[ASN] 終端畫面送出被擋下，沒有寄成信', JSON.stringify({ termShown: termShown.value, remoteShown: remoteShown.value, termCompose: termCompose.value, hint: composeEl.value?.placeholder || '' }))
      say?.({ key: 'term-send', text: TERM_SEND_BLOCKED, tone: 'fail', priority: BAR_PRIORITY.failure, record: false })
    }
    // 提示字上寫的「那台電腦」名：別台的終端才有（本機夥伴的 device 也會有值，是自己這台的名字，所以本機那一支不傳，見 composeHint）
    const termMachine = computed(() => props.friend?.device || props.friend?.machine || props.friend?.nodeName || '')
    const composeHint = computed(() => (composeLocked.value ? displayOnlyHint(props.friend) : termCompose.value ? (remoteCompose.value ? (inputPhase.value !== 'typing' ? composeRemoteHint(termViewName.value, termMachine.value) : composeTermHint(termViewName.value, termMachine.value)) : composeTermHint(termViewName.value)) : composePlaceholder(props.winMode)))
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
    // LINE 外觀：每則的「連續訊息／日期膠囊」旗標（lib/chat/line-chat.mjs）；其他外觀不算
    const isLine = computed(() => props.skin === 'line')
    // LINE 電腦版（#1527）：工具列固定成輸入框上方的一排圖示（表情、附件／圖片、截圖、通話…），輸入框左邊不再有「＋」和圖片鈕，所以也不用「＞」收合
    const lineRow = computed(() => isLine.value && !props.noBar)
    const dayNow = ref(Date.now())
    let dayTimer = 0
    const armDay = () => {
      const n = new Date()
      const next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 1).getTime()
      dayTimer = setTimeout(() => { dayNow.value = Date.now(); armDay() }, Math.max(1000, next - n.getTime()))
    }
    onMounted(armDay)
    let offDay = null
    onMounted(() => { offDay = props.screen?.onVisibility(() => { if (props.screen.visible()) dayNow.value = Date.now() }) })
    onBeforeUnmount(() => { clearTimeout(dayTimer); if (typeof offDay === 'function') offDay() })
    const lrows = computed(() => lineRows(props.log, { now: dayNow.value, friendNick: props.friend?.nick }))
    const follow = useFollowLatest(msgsEl)
    const scrollDown = follow.goLatest
    onUpdated(follow.noteAsk)
    // ---- 往上捲自動載入更舊的信：捲到距頂端 120px 內就向樞紐要；載入後停在原本看的那一則 ----
    const older = reactive({})   // 好友 id → 'loading'｜'done'（沒有更早的了）
    let armed = true, keep = null, holdUntil = 0   // holdUntil：跳到某一則的捲動期間不自動載入更舊的（#1530）；armed：上次失敗後要先離開頂端才再試；keep：載入前的 scrollTop／scrollHeight（載入完成後補償）
    const getKeep = () => keep, setKeep = v => { keep = v }, setHoldUntil = v => { holdUntil = v }   // 跳到某一則（jumpToSeq）要借用 keep、改 holdUntil：這三個變數留在這一段，別段只能透過這三支讀寫（#2479 清債，切檔才加）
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
      follow.noteScroll()
      if (rearmed(el.scrollTop)) armed = true
      void checkTop()
    }
    watch(() => props.log, (next, prev) => { follow.onLog(next, prev, Boolean(keep)); nextTick(checkTop) })
    watch(() => props.friend?.id, () => { armed = true; scrollDown(); nextTick(checkTop) }, { flush: 'sync' })
    // 切回這個分頁（asn#3005）：離開前正在用終端（打過字、貼過或點過它）才交回終端；在下方輸入框打字、或只是看著，照舊回輸入框。
    // 不然切過去直接打一句話，字會一個一個送給夥伴，停在權限框時按到數字就等於選了
    let usingTerm = false
    const onTermUsed = () => { usingTerm = true }
    watch(termShown, on => { if (!on) usingTerm = false })
    const focusBack = () => { if (!(termShown.value && usingTerm && tvEl.value?.takeFocus?.())) focusComposeNow(composeEl) }
    watch(() => props.active, a => { if (a) { scrollDown(); nextTick(() => { focusBack(); checkTop() }) } })
    // 終端畫面：整句打進那個終端。還沒在打字就先開始（第一次那台會跳確認框），字由打字元件排著、開始了才送
    let unsentKey = ''
    function sendToTerm(text) {
      unsentKey = draftKey.value
      draft.value = ''; pickerOpen.value = false
      if (localCompose.value) { nextTick(() => { if (tvEl.value?.sendLine) tvEl.value.sendLine(text); else { refuseTermSend(); restoreDraft(text) } }); return }
      if (!typingShown.value) remoteTyping.value = true
      nextTick(() => { if (rinEl.value?.sendLine) rinEl.value.sendLine(text); else { refuseTermSend(); restoreDraft(text) } })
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
    // 按鍵區第二列（#2738）：畫面上有編號選項就放數字鈕（前四個）；沒有才放網址長鈕（四格合併，一個網址直接開、兩個以上從下方滑出清單）。
    // 兩種同時有時數字優先、網址不放
    const numberKeyList = computed(() => numberKeys(findNumberedOptions(screenPlain.value)))
    const urlRow = computed(() => urlRowView(numberKeyList.value.length ? [] : findLoginUrls(screenPlain.value)))
    const copyNote = ref('')
    let copyTimer = 0
    const copyScreen = async () => {
      clearTimeout(copyTimer)
      try { await navigator.clipboard.writeText(screenPlain.value); copyNote.value = KEYS_TEXT.copied } catch (e) { console.info('[ASN] 複製畫面文字失敗', String(e?.message ?? e)); copyNote.value = KEYS_TEXT.copyFailed }
      copyTimer = setTimeout(() => { copyNote.value = '' }, 2500)
    }
    // 畫面上認得的網址在這台開（手機走系統瀏覽器的 Intent、電腦走預設瀏覽器）；Rust 端 open_link 再驗一次協定
    const openLogin = u => { if (findLoginUrls(u?.url).length) openLink(u.url)?.catch?.(e => console.info('[ASN] 開啟網址失敗', String(e?.message ?? e))) }
    // 網址長鈕：一個網址直接開；兩個以上不在這裡開清單，告訴外面（'urls-open'），由手機頁升起 m.html 的 .m-ops 底部抽屜
    // （同用量條的 'usage-open'：抽屜開著是一筆瀏覽記錄，系統返回鍵只關掉抽屜；清單內容讀這裡的 urlRow，點某一列再回來呼叫 openLogin）
    const onUrlRow = () => {
      const row = urlRow.value
      if (row.kind === 'one') openLogin(row.items[0])
      else if (row.kind === 'many') emit('urls-open')
    }
    onBeforeUnmount(() => clearTimeout(copyTimer))
    // 沒送進終端的字放回輸入框（輸入框已經有新的字就接在後面，不蓋掉）
    function restoreDraft(text) {
      const t = String(text ?? '')
      if (!t) return
      const key = unsentKey || draftKey.value, now = drafts.read(key)
      drafts.write(key, now.trim() ? t + '\n' + now : t)
    }
    function send() {
      if (termCompose.value) { const t = draft.value.trim(); if (t) sendToTerm(t); return }
      if (draft.value.trim() && (termScreenShown.value || isTermComposeHint(composeEl.value?.placeholder))) { refuseTermSend(); return }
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
      if (!f || f.room === true || f.panel || !props.selfNode || f.node !== props.selfNode || !f.partnerId || typeof props.agentApi?.partnerRepo !== 'function') return   // 名單沒帶夥伴代號的條目查不到（不拿名字猜）
      let r = null
      try { r = await props.agentApi.partnerRepo(f.partnerId) } catch (e) { console.info('[ASN] 讀不到夥伴的 GitHub 倉庫', String(e?.message ?? e)) }
      if (mine === repoSeq) partnerRepo.value = parseRepo(r) ? r : ''
    }
    // 逐項比對值（名單每同步一次夥伴物件就整個換新，#3015）；關掉又開起來可能換了工作資料夾，所以離線與否也算
    watch([() => props.friend?.id, () => props.friend?.partnerId, () => props.friend?.node, () => props.selfNode, () => props.friend?.status === 'offline'], loadRepo, { immediate: true })
    const refCtx = computed(() => (isRoom.value ? { room: true, ...refRange(props.log, props.friend?.lastSeq) } : { room: false, repo: partnerRepo.value }))
    const bodyHtml = text => withCodeCopy(linkRefs(isRoom.value ? markMentions(renderMarkdown(text), props.friend?.mentionable?.map(t => t.label)) : renderMarkdown(text), refCtx.value))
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
    const onComposeFocus = () => { composeFocus.value = true; usingTerm = false }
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
    return {
      composeLocked, tvEl, onTermUsed, abEl, canReopen, reopenPartner, termCompose, composeHint, composeTitle, sendLabel,
      collapsed, classes, side, displayOnly, loginText, isNotice, warn, barArrow, foldLocked, foldTip, lay,
      isLine, lineRow, lrows, scrollDown, followTail: follow.followTail, showLatest: follow.showLatest, getKeep, setKeep, setHoldUntil, noteText, onScroll, onRemoteScreen,
      keyRowShown, keysUsable, pressKey, confirmNote, waitSnap, numberKeyList, urlRow, onUrlRow, copyNote, copyScreen, openLogin,
      restoreDraft, send, mention, menuEl, mentionMore, syncMore, bodyHtml, composeFocus, lcToolsOpen,
      lcTyping, openLcTools, onComposeFocus, onComposeBlur, onDraftInput, pickMention, onComposeKey, onEnter,
      nudge
    }
}
