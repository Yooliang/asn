import { openLink } from '../../core/tauri.mjs'
import { renderMarkdown } from '../markdown.mjs'
import { fromAi } from '../text.mjs'
import {
  SEND_LABEL, SEND_LABEL_TERM, composeHintTitle, composePlaceholder, composeRemoteHint, composeTermHint
} from '../compose.mjs'
import { foldBarArrow, SIDE_FOLD_LOCK_TIP, isCollapsed, msgLayout, paneClasses, sideOf } from '../../roster/merge.mjs'
import { composeReply } from '../reply-quote.mjs'
import { applyMention, markMentions, mentionOptions, mentionQuery } from '../mention.mjs'
import { KEYS_TEXT, joinWrapped, findLoginUrls, findNumberedOptions, numberKeys, urlRowView } from '../../term/term-keys.mjs'
import { loginNote, warnKind } from '../../call/head-tone.mjs'
import { displayOnlyHint, isDisplayOnly, remoteComposeOn } from '../../partner/display-only.mjs'
import { TOP_THRESHOLD, keepScroll, olderNote, rearmed, startsLater, wantsOlder } from '../scrollback.mjs'
import { DAY_CHECK_MS, fitField, lineRows, sameDay } from '../line-chat.mjs'
import { linkRefs, parseRepo, refRange } from '../msg-ref.mjs'
import { withCodeCopy } from '../copy-actions.mjs'
import { focusComposeOnOpen } from './focus.mjs'
import { sinceMs } from '../../core/paced-query.mjs'
import { rowKeys, useFollowLatest } from '../follow-latest.mjs'
import { BOTTOM_SLACK } from '../../term/term-history.mjs'

const { computed, ref, watch, nextTick, reactive, onBeforeUnmount, onMounted, onUpdated } = Vue
const OLDER_BUSY_WAIT_MS = 100

export function usePaneCompose({
  props, emit, draft, draftKey, drafts, pickerOpen, nudgeCooling, plusOpen, replying, msgsEl, composeEl, isRoom, termViewName,
  termShown, remoteShown, remoteTyping, remoteBar, rinEl, canRemoteInput, typingShown, typingEndedNote,
  inputPhase
}) {
    // 看別台的終端時（電腦版）：輸入框直接打進那個終端（#1288），提示字與按鈕字跟著換
    // 打字或觀看已經因為離開分頁而結束（可重新開始）時退回「傳送」：要不要重新開始由本人用「終端」切換決定，不由輸入框代按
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
    const termMachine = computed(() => props.friend?.device || props.friend?.machine || props.friend?.nodeName || '')
    const composeHint = computed(() => (composeLocked.value ? displayOnlyHint(props.friend) : termCompose.value ? (remoteCompose.value ? (inputPhase.value !== 'typing' ? composeRemoteHint(termViewName.value, termMachine.value) : composeTermHint(termViewName.value, termMachine.value)) : composeTermHint(termViewName.value)) : props.placeholder || composePlaceholder(props.winMode)))
    const composeTitle = computed(() => (composeLocked.value ? displayOnlyHint(props.friend) : termCompose.value ? '' : composeHintTitle(props.winMode)))
    const sendLabel = computed(() => (termCompose.value ? SEND_LABEL_TERM : SEND_LABEL))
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
    const isLine = computed(() => props.skin === 'line')
    const lineRow = computed(() => isLine.value && !props.noBar)
    const dayNow = ref(Date.now())
    const turnDay = () => { const t = Date.now(); if (!sameDay(dayNow.value, t)) dayNow.value = t }
    let dayTimer = 0
    let offDay = null
    onMounted(() => {
      dayTimer = setInterval(turnDay, DAY_CHECK_MS)
      offDay = props.screen?.onVisibility(() => { if (props.screen.visible()) turnDay() })
    })
    onBeforeUnmount(() => { clearInterval(dayTimer); if (typeof offDay === 'function') offDay() })
    const lrows = computed(() => lineRows(props.log, { now: dayNow.value, friendNick: props.friend?.nick }))
    const rkeys = computed(() => rowKeys(props.log))
    const follow = useFollowLatest(msgsEl)
    const scrollDown = follow.goLatest
    onUpdated(follow.noteAsk)
    const older = reactive({})
    let armed = true, keep = null, heldAt = -Infinity, holdMs = 0
    const getKeep = () => keep, setKeep = v => { keep = v }, holdFor = ms => { heldAt = Date.now(); holdMs = ms }
    const noteText = computed(() => olderNote(older[props.friend?.id], props.log.length > 0))
    const atEnd = id => ['done', 'full'].includes(older[id])
    const olderFailed = computed(() => older[props.friend?.id] === 'failed')
    function retryOlder() { armed = true; void (props.log.length ? checkTop() : checkEmpty()) }
    const waitBusy = r => (r?.busy ? new Promise(done => setTimeout(done, OLDER_BUSY_WAIT_MS)) : undefined)
    async function checkEmpty() {
      const id = props.friend?.id
      if (!id || !props.loadOlder || isRoom.value || displayOnly.value || props.friend.isNotice || props.log.length || older[id] === 'loading' || !msgsEl.value?.clientHeight) return
      older[id] = 'loading'
      let r
      try { r = await props.loadOlder(id) } catch { r = { error: true } }
      await waitBusy(r)
      older[id] = r?.error && !r.signedOut ? 'failed' : undefined
      await nextTick()
      if (props.friend?.id === id) await (r?.busy ? checkShown() : checkTop())
    }
    function applyKeep() {
      const el = msgsEl.value, reading = !follow.atLatest()
      if (reading && el && keep) el.scrollTop = keepScroll(keep.top, keep.h, el.scrollHeight)
      keep = null
      if (!reading) return scrollDown()
    }
    let loadedMore = false
    watch(() => [props.friend?.id, rkeys.value[0]], ([id, top], [wasId, wasTop]) => { if (id === wasId && top !== wasTop && atEnd(id)) older[id] = undefined })
    function trimAtBottom(el) {
      const f = props.friend
      if (!loadedMore || !f || !props.loadOlder || el.scrollHeight - el.scrollTop - el.clientHeight > BOTTOM_SLACK) return
      loadedMore = false
      void props.loadOlder(f.id, { trim: true })
    }
    function holdOlder() {
      if (follow.atLatest()) return false
      loadedMore = true
      return true
    }
    async function checkTop() {
      const el = msgsEl.value, f = props.friend
      if (!el || !f || !props.loadOlder || keep || sinceMs(heldAt, Date.now()) < holdMs) return
      if (!wantsOlder({ top: el.scrollTop, state: olderFailed.value ? undefined : older[f.id], armed, visible: el.clientHeight > 0, hasLog: props.log.length > 0 })) return
      const id = f.id
      const short = el.scrollHeight - el.clientHeight <= TOP_THRESHOLD
      older[id] = 'loading'
      await nextTick()
      keep = { top: el.scrollTop, h: el.scrollHeight }
      let r
      try { r = await props.loadOlder(id) } catch { r = { more: true, added: 0, error: true } }
      if (r?.busy) {
        keep = null
        await waitBusy(r)
        older[id] = undefined
        return checkTop()
      }
      if (r?.error) armed = false
      if (r?.added > 0 && !short) loadedMore = true
      older[id] = r?.error && !r.signedOut ? 'failed' : r && r.more === false ? (r.full ? 'full' : 'done') : undefined
      await nextTick()
      await applyKeep()
      await checkTop()
    }
    function onScroll() {
      const el = msgsEl.value
      if (!el) return
      follow.noteScroll()
      trimAtBottom(el)
      if (rearmed(el.scrollTop)) armed = true
      void checkTop()
    }
    watch(() => props.log, (next, prev) => {
      if (atEnd(props.friend?.id) && startsLater(next, prev)) older[props.friend.id] = undefined
      follow.onLog(next, prev, Boolean(keep))
      if (next.length && !prev?.length && olderFailed.value) { armed = true; older[props.friend.id] = undefined }
      nextTick(() => nextTick(checkTop))
    })
    const checkShown = () => Promise.all([checkTop(), checkEmpty()])
    onMounted(() => { scrollDown(); if (!props.friend?.isNotice && !displayOnly.value) nextTick(checkShown) })
    watch(() => props.friend?.historyFailed, (failed, was) => { if (was && !failed && olderFailed.value && !props.log.length) older[props.friend.id] = undefined })
    watch(() => props.friend?.id, () => { armed = true; scrollDown(); nextTick(checkShown) }, { flush: 'sync' })
    let usingTerm = false
    const onTermUsed = () => { usingTerm = true }
    watch(termShown, on => { if (!on) usingTerm = false })
    const focusBack = () => { if (!(termShown.value && usingTerm && tvEl.value?.takeFocus?.())) focusComposeOnOpen(composeEl) }
    watch(() => props.active, a => { if (a) { scrollDown(); nextTick(() => { focusBack(); checkShown() }) } })
    let unsentKey = ''
    function sendToTerm(text) {
      unsentKey = draftKey.value
      draft.value = ''; pickerOpen.value = false
      if (localCompose.value) { nextTick(() => { if (tvEl.value?.sendLine) tvEl.value.sendLine(text); else restoreDraft(text) }); return }
      if (!typingShown.value) remoteTyping.value = true
      nextTick(() => { if (rinEl.value?.sendLine) rinEl.value.sendLine(text); else restoreDraft(text) })
    }
    const remoteScreen = ref({ text: '', cols: 0 })
    const onRemoteScreen = s => { if (s && typeof s.text === 'string') remoteScreen.value = s }
    const pendingTerm = ref(false)
    watch(() => remoteShown.value || pendingTerm.value, on => { if (!on) remoteScreen.value = { text: '', cols: 0 } })
    watch(() => props.friend?.id, () => { pendingTerm.value = false })
    const keyRowShown = computed(() => (props.noBar || props.phone) && (remoteShown.value || pendingTerm.value))
    const keysUsable = computed(() => remoteCompose.value)
    const pressKey = k => {
      if (!keysUsable.value || !k?.seq) return
      if (!typingShown.value) remoteTyping.value = true
      nextTick(() => rinEl.value?.sendKey?.(k.seq))
    }
    const screenPlain = computed(() => joinWrapped(remoteScreen.value.text, remoteScreen.value.cols))
    const waitSnap = computed(() => remoteScreen.value.text)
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
    function restoreDraft(text) {
      const t = String(text ?? '')
      if (t) drafts.back(unsentKey || draftKey.value, t)
    }
    function send() {
      if (termCompose.value) { const t = draft.value.trim(); if (t) sendToTerm(t); return }
      let text = draft.value.trim(); if (!text || displayOnly.value) return
      const rep = replying.value
      if (rep) text = composeReply(rep, text)
      if (rep) emit('send', text, { replySeq: rep.seq }); else emit('send', text)
      draft.value = ''; pickerOpen.value = false; replying.value = null; mention.value = null
    }
    const mention = ref(null)
    const menuEl = ref(null), mentionMore = ref(false)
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
    watch([() => props.friend?.id, () => props.friend?.partnerId, () => props.friend?.node, () => props.selfNode, () => props.friend?.status === 'offline'], loadRepo, { immediate: true })
    const refCtx = computed(() => (isRoom.value ? { room: true, ...refRange(props.log, props.friend?.lastSeq) } : { room: false, repo: partnerRepo.value }))
    const bodyHtml = (text, m, tab = 0) => withCodeCopy(linkRefs(isRoom.value ? markMentions(renderMarkdown(text, { ai: fromAi(m) }), props.friend?.marks?.labels, props.friend?.marks?.aiNames) : renderMarkdown(text, { ai: fromAi(m) }), { ...refCtx.value, tab }))
    function fitCompose() {
      const el = composeEl.value
      if (!el) return
      const box = msgsEl.value, top = box?.scrollTop
      fitField(el, isLine.value)
      if (box && box.scrollTop !== top) box.scrollTop = top
    }
    watch([draft, isLine], () => nextTick(fitCompose), { flush: 'post' })
    const composeFocus = ref(false), lcToolsOpen = ref(false)
    const lcTyping = computed(() => isLine.value && !lineRow.value && (draft.value !== '' || (props.noBar && composeFocus.value)) && !lcToolsOpen.value)
    watch(draft, v => { if (v === '') lcToolsOpen.value = false })
    function openLcTools(ev) {
      lcToolsOpen.value = true
      if (ev && ev.detail === 0) { const plus = ev.currentTarget?.parentElement?.querySelector('.mc-plus'); nextTick(() => plus?.focus()) }
    }
    const onComposeFocus = () => { composeFocus.value = true; usingTerm = false }
    const onComposeBlur = () => { composeFocus.value = false; mention.value = null; if (draft.value === '') lcToolsOpen.value = false }
    onMounted(() => nextTick(fitCompose))
    function onDraftInput() {
      if (!isRoom.value) return
      const q = mentionQuery(draft.value, composeEl.value?.selectionStart, props.friend?.mentionable)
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
    const sizeWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(follow.noteSize) : null
    watch(msgsEl, el => { sizeWatch?.disconnect(); if (el) sizeWatch?.observe(el) }, { flush: 'post' })
    onBeforeUnmount(() => sizeWatch?.disconnect())
    const tipEl = ref(null), tipH = ref(0)
    const tipWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(([e]) => { tipH.value = Math.ceil(e.target.getBoundingClientRect().height) }) : null
    watch(tipEl, el => { tipWatch?.disconnect(); tipH.value = 0; if (el) tipWatch?.observe(el) }, { flush: 'post' })
    onBeforeUnmount(() => tipWatch?.disconnect())
    const tipRoom = computed(() => (tipH.value ? { '--voice-tip-h': tipH.value + 'px' } : null))
    function nudge() {
      if (nudgeCooling.value) return
      nudgeCooling.value = true; setTimeout(() => { nudgeCooling.value = false }, 2500)
      emit('nudge')
    }
    return {
      composeLocked, tvEl, onTermUsed, abEl, canReopen, reopenPartner, termCompose, composeHint, composeTitle, sendLabel,
      collapsed, classes, side, displayOnly, loginText, isNotice, warn, barArrow, foldLocked, foldTip, lay,
      isLine, lineRow, lrows, rkeys, scrollDown, followTail: follow.followTail, showLatest: follow.showLatest, getKeep, setKeep, holdFor, waitBusy, holdOlder, noteText, olderFailed, retryOlder, onScroll, onRemoteScreen,
      keyRowShown, pendingTerm, keysUsable, pressKey, waitSnap, numberKeyList, urlRow, onUrlRow, copyNote, copyScreen, openLogin,
      restoreDraft, send, mention, menuEl, mentionMore, syncMore, bodyHtml, composeFocus, lcToolsOpen,
      lcTyping, openLcTools, onComposeFocus, onComposeBlur, onDraftInput, pickMention, onComposeKey, onEnter,
      nudge, tipEl, tipRoom
    }
}
