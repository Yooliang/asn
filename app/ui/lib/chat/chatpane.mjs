// 對話區元件：分開模式的對話視窗（chat.html）與整合模式右邊的分頁內容（list.html）共用同一份版面。
// 只顯示、只發事件（send／nudge／toggle-dp），不碰網路與 Tauri；信件內文與名稱一律先跳脫才進 v-html（訊息內文走 markdown.mjs，自帶跳脫與白名單淨化）。
import { renderMarkdown } from './markdown.mjs'
import { EMO, emo, fmt, fmtDate, initial, plain } from './text.mjs'
import { AsnAvatar } from '../avatar/avatar-badge.mjs'
import { UI_KIT } from '../core/ui-kit.mjs'
import { QUOTE_PREFIX } from './reply-quote.mjs'
import { MENTION_MORE_HINT } from './mention.mjs'
import { FILE_ACCEPT, formatBytes, photoTitle } from '../photo/photo.mjs'
import { useGrid } from '../photo/photo-inline.mjs'
import { AttActions } from '../photo/att-actions.mjs'
import { AttPhoto } from '../photo/att-photo.mjs'
import { Annotator } from '../photo/annotator.mjs'
import { ActionBar } from './actionbar.mjs'
import { TermView } from '../term/term-view.mjs'
import { RemoteView } from '../term/term-remote.mjs'
import { GRACE_AGAIN_LABEL } from '../term/term-grace.mjs'
import { RemoteInput, INPUT_LABEL, INPUT_TIP, INPUT_TEXT } from '../term/term-remote-input.mjs'
import { TERM_KEYS, KEYS_TEXT } from '../term/term-keys.mjs'
import { TERM_BTN_MSG, TERM_BTN_TERM } from '../term/term-entry.mjs'
import { headerPsm } from '../tasks/tasks.mjs'
import { CallView } from '../call/call-view.mjs'
import { ConfirmCards } from '../rooms/group-sheet.mjs'
import { readLabel, readTitle } from '../mobile/mobile-rooms.mjs'
import { CALL_END_NOTE } from '../call/call-end.mjs'
import { dupCloseLabel } from '../partner/dup-windows.mjs'
import { isVoiceMsg } from '../voice/voice-mark.mjs'
import { noticeDevOf } from '../notice/notice.mjs'
import { DISPLAY_ONLY_TAG } from '../partner/display-only.mjs'
import { clockLabel, sentStateText } from './line-chat.mjs'
import { MEMBER_NOT_FRIEND } from '../rooms/groups.mjs'
import { STATUS_LABEL } from '../partner/partner-status.mjs'
import { usePaneTerm } from './chatpane/pane-term.mjs'
import { usePaneCompose } from './chatpane/pane-compose.mjs'
import { usePanePhoto } from './chatpane/pane-photo.mjs'
import { usePaneTalk } from './chatpane/pane-talk.mjs'
import { usePaneUsage } from './chatpane/pane-usage.mjs'
import { UsageBar } from '../usage/usage-bar.mjs'
import { CHATPANE_PROPS } from './chatpane/props.mjs'
import { CHATPANE_TEMPLATE } from './chatpane/template.mjs'

const { computed } = Vue
const STATUS = STATUS_LABEL   // 狀態字來自 partner-status.mjs 的唯一對照表

export const ChatPane = {
  name: 'ChatPane',
  components: { ...UI_KIT, UsageBar, Annotator, ActionBar, CallView, ConfirmCards, AsnAvatar, TermView, RemoteView, RemoteInput, AttActions, AttPhoto },
  props: CHATPANE_PROPS,
  emits: ['send', 'nudge', 'toggle-dp', 'attach', 'call-state', 'group-decide', 'group-menu', 'remote-started', 'remote-ended', 'back', 'op-hold', 'op-release', 'usage-open', 'viewer'],
  setup(props, { emit }) {
    const {
      draft, pickerOpen, nudgeCooling, plusOpen, onToolbarClick, replying, msgsEl, composeEl, onOpNote, opLine,
      opHold, opRelease, opPressHold, opPressRelease, isRoom, opsItems, groupItems, pickMenu, isAsn,
      termViewName, termPartnerId, termEntryView, canTermView, stuckNoteText, termViewOn, termShown, canRemote,
      remoteOn, remoteShown, remoteTyping, remoteBar, rinEl, setRemoteBar, stopTyping, canRemoteInput,
      typingShown, paneTermShown, remoteLive, rvEl, typingEndedNote, inputPhase, onInputRefused, restartView,
      mSwitch, mToggle, showMsgs, showTerm, termBar, toggleTerm, showWaiting, sideCol
    } = usePaneTerm({ props, emit })
    const {
      composeLocked, tvEl, abEl, canReopen, reopenPartner, termCompose, composeHint, composeTitle, sendLabel,
      collapsed, classes, side, displayOnly, loginText, isNotice, warn, barArrow, foldLocked, foldTip, lay,
      isLine, lineRow, lrows, scrollDown, getKeep, setKeep, setHoldUntil, noteText, onScroll, onRemoteScreen,
      keyRowShown, keysUsable, pressKey, confirmNote, waitSnap, loginUrls, copyNote, copyScreen, openLogin,
      restoreDraft, send, mention, menuEl, mentionMore, syncMore, bodyHtml, composeFocus, lcToolsOpen,
      lcTyping, openLcTools, onComposeFocus, onComposeBlur, onDraftInput, pickMention, onComposeKey, onEnter,
      nudge
    } = usePaneCompose({
      props, emit, draft, pickerOpen, nudgeCooling, plusOpen, replying, msgsEl, composeEl, isRoom,
      termViewName, termShown, remoteShown, remoteTyping, remoteBar, rinEl, canRemoteInput, typingShown,
      typingEndedNote, inputPhase
    })
    const {
      fileEl, photoBusy, photoMsg, pickPhoto, camEl, openCamera, pickCamera, cameraMissed, onPaste, shotOk,
      annot, startShot, annotDone, annotCancel, viewer, zoom, zoomer, pvStyle, expired, savedHere, revealSaved,
      wantInline, imgsOf, filesOf, picState, picSrc, picBox, picActs, picNote, picBig, gridCellPx, attItems,
      actPhoto, openPhoto, stepViewer, swipeDown, swipeUp, swipeCancel, saveViewer, closeViewer
    } = usePanePhoto({ props, emit, draft, pickerOpen, msgsEl, composeEl })
    const {
      insertEmo, micClick, canReply, startReply, actAt, tapMsg, cancelReply, msgQuote, jumpNote, jumpTo,
      onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, spkOff, spkVendorKey, speakerAv, msgKey, msgTier,
      msgStatusTip, spk, speaking, speakTip, speak, micTip, call, showCallBtn, callActive, startCall, hangUp,
      showDictBtn, dictPhase, dictLabel, dictTip, dictClick, shownBody, voiceNote, closeDup, dupPressed, docEl,
      onBodyClick
    } = usePaneTalk({
      props, emit, draft, pickerOpen, replying, msgsEl, composeEl, isRoom, displayOnly, isNotice, scrollDown,
      getKeep, setKeep, setHoldUntil, shotOk, viewer, stepViewer, closeViewer
    })
    // 下面三個 computed 要讀後面才宣告的 photoMsg／savedHere／voiceNote：切檔時從「操作進度」那一段移到這裡（都是惰性求值，位置不影響行為）（#2479 清債）
    // 最下面那條狀態列的優先順序（#2177）：需要使用者看到或動手的提示（危險、語音、要不要重試等帶按鈕或 ask／warn 的遠端提示、另存完成的「開啟資料夾」）
    // 一律排在進度前面；進度只取代純資訊的行（資訊級遠端狀態、跳轉提示、等回信、上次接收訊息）。被前面的提示蓋住時，進度字附在後面，不讓成功的倒數在看不到時跑完
    const barFirst = computed(() => { const r = remoteBar.value; return !!r && r.level !== 'danger' && (r.level === 'ask' || r.level === 'warn' || !!r.restartable || !!r.stoppable) })
    const opShown = computed(() => !!opLine.value && !(remoteBar.value && remoteBar.value.level === 'danger') && !voiceNote.value && !barFirst.value && !(photoMsg.value && savedHere.value))
    const barClass = computed(() => (opShown.value ? ['typing-op', 'is-' + opLine.value.phase] : remoteBar.value ? ['typing-remote', 'typing-' + remoteBar.value.level] : usageOff.value ? ['usage-strip-off'] : usageShown.value && barIdle.value ? ['usage-strip'] : []))
    // header 的個人訊息：背景工作件數已經在「工作項目」大按鈕上，拿掉那段（#539 之三）；群組照舊
    // 手機（noBar）沒有那顆按鈕，件數照樣留在個人訊息裡
    // ---- 群組：點成員跳一對一（#1515）。只有群組裡別人的訊息、而且有成員鍵（fk）才能點；自己的訊息不能點 ----
    const canJump = m => !!(isRoom.value && props.openMember && m && m.k === 'them' && m.fk)
    const jumpLabel = m => `開啟和 ${plain(m.who || props.friend?.nick || '')} 的對話`
    function jumpMember(key) {
      if (!key || !props.openMember) return
      let ok = false
      try { ok = props.openMember(key, props.friend?.partners?.[key]) !== false } catch { ok = false }   // 群組偽夥伴（roomPseudoFriend）帶著「成員鍵 → 夥伴代號」，後台沒給代號的成員查不到＝不跳（#2479）
      if (!ok) photoMsg.value = MEMBER_NOT_FRIEND   // 不跳，用輸入列下方那一行說明
    }
    // 名字、頭像本身被點（不讓整則訊息的點擊（回覆選單）接著觸發）
    function onSpk(m, ev) { if (!canJump(m)) return; ev?.stopPropagation(); ev?.preventDefault(); jumpMember(m.fk) }
    // 用量列（#2708）：閒著時（沒有任何正在發生的事要說）佔用最下面那一條；手機關掉開關時閒著就整條不顯示
    const { usageV, usageShown, usageRecalc, usageSince, usageSinceReset } = usePaneUsage({ props, isRoom, isNotice })
    const barIdle = computed(() => !(remoteBar.value || voiceNote.value || opLine.value || photoMsg.value || jumpNote.value || showWaiting.value))
    const usageOff = computed(() => props.usageBar === false && barIdle.value)
    const toPsm = computed(() => (props.friend?.room === true || props.noBar ? props.friend?.psm ?? '' : headerPsm(props.friend?.psm)))
    return { usageV, usageShown, usageRecalc, usageSince, usageSinceReset, usageOff, barIdle, abEl, canReopen, reopenPartner, opLine, opHold, opRelease, opPressHold, opPressRelease, opShown, barFirst, barClass, onOpNote,confirmNote, stuckNoteText, TERM_KEYS, KEYS_TEXT, keyRowShown, keysUsable, pressKey, copyScreen, copyNote, loginUrls, openLogin, onRemoteScreen, lineRow, composeFocus, lcToolsOpen, lcTyping, openLcTools, onComposeFocus, onComposeBlur, camEl, openCamera, pickCamera, cameraMissed, canJump, jumpLabel, jumpMember, onSpk, isLine, lrows, clockLabel, sentStateText, plusOpen, onToolbarClick, sendLabel, termCompose, inputPhase, waitSnap, onInputRefused, restoreDraft, tvEl, INPUT_TEXT, rvEl, restartView, typingEndedNote, GRACE_AGAIN_LABEL, remoteBar, rinEl, setRemoteBar, stopTyping, remoteLive, mSwitch, mToggle, showMsgs, showTerm, TERM_BTN_MSG, TERM_BTN_TERM, paneTermShown, remoteTyping, canRemoteInput, typingShown, INPUT_LABEL, INPUT_TIP, canRemote, remoteOn, remoteShown, termBar, canTermView, termViewOn, termShown, termEntryView, toggleTerm, termViewName, termPartnerId, dupCloseLabel, closeDup, dupPressed, toPsm, displayOnly, composeLocked, DISPLAY_ONLY_TAG, actAt, tapMsg, replying, canReply, startReply, cancelReply, msgQuote, jumpTo, jumpNote, mention, menuEl, mentionMore, syncMore, MENTION_MORE_HINT, bodyHtml, onDraftInput, pickMention, onComposeKey, speakerAv, spkOff, spkVendorKey, isRoom, opsItems, groupItems, pickMenu, isVoiceMsg, showDictBtn, dictPhase, dictLabel, dictTip, dictClick, shownBody, CALL_END_NOTE, showCallBtn, isAsn, isNotice, showWaiting, noticeDevOf, warn, loginText, renderMarkdown, onBodyClick, onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, onEnter, call, callActive, startCall, hangUp, micClick, msgKey, msgTier, msgStatusTip, readLabel, readTitle, spk, speaking, speakTip, speak, micTip, voiceNote, docEl, FILE_ACCEPT, formatBytes, STATUS, EMO, sideCol, side, composeHint, composeTitle, collapsed, classes, lay, barArrow, foldTip, draft, pickerOpen, nudgeCooling, msgsEl, composeEl, noteText, onScroll, emo, plain, initial, fmt, fmtDate, send, nudge, insertEmo, fileEl, shotOk, annot, startShot, annotDone, annotCancel, photoBusy, photoMsg, savedHere, revealSaved, pickPhoto, onPaste, viewer, expired, openPhoto, saveViewer, closeViewer, stepViewer, swipeDown, swipeUp, swipeCancel, photoTitle, foldLocked, zoom, zoomer, pvStyle, imgsOf, filesOf, picState, picSrc, picBox, picActs, picNote, picBig, gridCellPx, attItems, actPhoto, useGrid, wantInline }
  },
  template: CHATPANE_TEMPLATE,
}
