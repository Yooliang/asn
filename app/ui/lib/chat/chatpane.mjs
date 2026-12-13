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
import { RemoteInput, INPUT_LABEL, INPUT_TIP } from '../term/term-remote-input.mjs'
import { TERM_BTN_MSG, TERM_BTN_TERM } from '../term/term-entry.mjs'
import { viewedBarLine } from '../term/term-viewed.mjs'
import { headerPsm } from '../tasks/tasks.mjs'
import { CallView } from '../call/call-view.mjs'
import { ConfirmCards } from '../rooms/group-sheet.mjs'
import { readLabel, readTitle } from '../mobile/mobile-rooms.mjs'
import { CALL_END_NOTE } from '../call/call-end.mjs'
import { dupCloseLabel } from '../partner/dup-windows.mjs'
import { isVoiceMsg } from '../voice/voice-mark.mjs'
import { NOTICE_SCREEN_LABEL, noticeDevOf } from '../notice/notice.mjs'
import { DISPLAY_ONLY_TAG } from '../partner/display-only.mjs'
import { clockLabel, sentStateText, sysLine } from './line-chat.mjs'
import { MEMBER_NOT_FRIEND } from '../rooms/groups.mjs'
import { STATUS_LABEL } from '../partner/partner-status.mjs'
import { usePaneTerm } from './chatpane/pane-term.mjs'
import { usePaneCompose } from './chatpane/pane-compose.mjs'
import { usePanePhoto } from './chatpane/pane-photo.mjs'
import { usePaneTalk } from './chatpane/pane-talk.mjs'
import { usePaneUsage } from './chatpane/pane-usage.mjs'
import { useBarLook, useBarSources, usePaneBar } from './chatpane/pane-bar.mjs'
import { BAR_PRIORITY } from '../status/bar-status.mjs'
import { UsageBar } from '../usage/usage-bar.mjs'
import { CHATPANE_PROPS } from './chatpane/props.mjs'
import { CHATPANE_TEMPLATE } from './chatpane/template.mjs'
import { OpenWaitPane } from '../term/open-wait-pane.mjs'
import { TermKeyArea } from '../term/term-key-area.mjs'
import { VoiceScreen } from '../../parts/voice-screen.mjs'

const { computed, ref, watch } = Vue
const STATUS = STATUS_LABEL   // 狀態字來自 partner-status.mjs 的唯一對照表

export const ChatPane = {
  name: 'ChatPane',
  components: { ...UI_KIT, UsageBar, Annotator, ActionBar, CallView, ConfirmCards, AsnAvatar, TermView, RemoteView, RemoteInput, AttActions, AttPhoto, OpenWaitPane, TermKeyArea, VoiceScreen },
  props: CHATPANE_PROPS,
  emits: ['send', 'nudge', 'toggle-dp', 'attach', 'call-state', 'group-decide', 'group-menu', 'remote-started', 'remote-ended', 'back', 'op-hold', 'op-release', 'usage-open', 'urls-open', 'bar-record', 'viewed-stop', 'viewer'],
  setup(props, { emit }) {
    // 對話底部那一條：訊息管理員先建好，各區塊只用 say／bar.withdraw 說話（lib/status/bar-status.mjs）
    const { bar, say, barMsg, fid } = usePaneBar({ props, emit })
    const {
      draft, draftKey, drafts, pickerOpen, nudgeCooling, plusOpen, onToolbarClick, replying, msgsEl, composeEl, onOpNote, onOpRecord, opLine,
      opHold, opRelease, opPressHold, opPressRelease, isRoom, opsItems, groupItems, pickMenu, isAsn,
      termViewName, termPartnerId, termEntryView, canTermView, stuckNoteText, termViewOn, termShown, canRemote,
      remoteOn, remoteShown, remoteTyping, remoteBar, rinEl, setRemoteBar, canRemoteInput,
      typingShown, paneTermShown, remoteLive, rvEl, typingEndedNote, inputPhase, onInputRefused,
      mSwitch, mToggle, showMsgs, showTerm, termBar, toggleTerm, showWaiting, sideCol
    } = usePaneTerm({ props, emit, bar, say })
    const {
      composeLocked, tvEl, onTermUsed, abEl, canReopen, reopenPartner, termCompose, composeHint, composeTitle, sendLabel,
      collapsed, classes, side, displayOnly, loginText, isNotice, warn, barArrow, foldLocked, foldTip, lay,
      isLine, lineRow, lrows, scrollDown, followTail, showLatest, getKeep, setKeep, setHoldUntil, noteText, onScroll, onRemoteScreen,
      keyRowShown, pendingTerm, keysUsable, pressKey, confirmNote, waitSnap, numberKeyList, urlRow, onUrlRow, copyNote, copyScreen, openLogin,
      restoreDraft, send, mention, menuEl, mentionMore, syncMore, bodyHtml, composeFocus, lcToolsOpen,
      lcTyping, openLcTools, onComposeFocus, onComposeBlur, onDraftInput, pickMention, onComposeKey, onEnter,
      nudge
    } = usePaneCompose({
      props, emit, draft, draftKey, drafts, pickerOpen, nudgeCooling, plusOpen, replying, msgsEl, composeEl, isRoom,
      termViewName, termShown, remoteShown, remoteTyping, remoteBar, rinEl, canRemoteInput, typingShown,
      typingEndedNote, inputPhase
    })
    const {
      fileEl, photoBusy, pickPhoto, camEl, openCamera, pickCamera, cameraMissed, cameraCancelled, onPaste, shotOk,
      annot, startShot, annotDone, annotCancel, viewer, viewerHere, viewerOpen, zoom, zoomer, pvStyle, pvTall, onPvLoad, expired, revealSaved, openSaved,
      wantInline, imgsOf, filesOf, picState, picSrc, picBox, picActs, picNote, picBig, gridCellPx, attItems, fileItems, fileHint,
      actPhoto, openPhoto, stepViewer, swipeDown, swipeUp, swipeCancel, saveViewer, closeViewer
    } = usePanePhoto({ props, emit, draft, draftKey, drafts, pickerOpen, msgsEl, composeEl, bar, say, fid })
    const {
      insertEmo, micClick, canReply, startReply, actAt, tapMsg, cancelReply, msgQuote, jumpTo,
      onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, spkOff, spkVendorKey, speakerAv, msgKey, msgTier,
      msgStatusTip, spk, speaking, speakTip, speak, micTip, call, showCallBtn, callActive, startCall, hangUp,
      showDictBtn, dictPhase, dictTip, dictClick, voiceView, voiceEdit, voiceRetry, voiceSend, shownBody, voiceNote, voiceFail, closeDup, dupPressed, docEl,
      onBodyClick, copyMsg
    } = usePaneTalk({
      props, emit, draft, draftKey, drafts, pickerOpen, replying, msgsEl, composeEl, isRoom, displayOnly, isNotice, scrollDown,
      getKeep,setKeep, setHoldUntil, shotOk, viewer, stepViewer, closeViewer, bar, say, fid, send
    })
    // header 的個人訊息：背景工作件數已經在「工作項目」大按鈕上，拿掉那段（#539 之三）；群組照舊
    // 手機（noBar）沒有那顆按鈕，件數照樣留在個人訊息裡
    // ---- 群組：點成員跳一對一（#1515）。只有群組裡別人的訊息、而且有成員鍵（fk）才能點；自己的訊息不能點 ----
    const canJump = m => !!(isRoom.value && props.openMember && m && m.k === 'them' && m.fk)
    const jumpLabel = m => `開啟和 ${plain(m.who || props.friend?.nick || '')} 的對話`
    function jumpMember(key) {
      if (!key || !props.openMember) return
      let ok = false
      try { ok = props.openMember(key, props.friend?.partners?.[key]) !== false } catch { ok = false }   // 群組偽夥伴（roomPseudoFriend）帶著「成員鍵 → 夥伴代號」，後台沒給代號的成員查不到＝不跳（#2479）
      if (!ok) say({ key: 'member', text: MEMBER_NOT_FRIEND, priority: BAR_PRIORITY.other, record: false })   // 不跳，用輸入列下方那一行說明（跳轉類不留記錄）
    }
    // 名字、頭像本身被點（不讓整則訊息的點擊（回覆選單）接著觸發）
    function onSpk(m, ev) { if (!canJump(m)) return; ev?.stopPropagation(); ev?.preventDefault(); jumpMember(m.fk) }
    // 用量列（#2708）：閒著時（沒有任何訊息要說）佔用最下面那一條；手機關掉開關時閒著就整條不顯示
    const { usageV, usageShown, usageRecalc, usageSince, usageSinceReset } = usePaneUsage({ props, isRoom, isNotice })
    const viewedLine = computed(() => viewedBarLine(props.beingViewed))   // 別台電腦連到這台的終端：誰、看還是打字（沒人連回 null）
    useBarSources({ bar, say, fid, opLine, voiceNote, voiceFail, showWaiting, visible: remoteLive, viewedLine })   // 會自己變化的來源（夥伴操作進度、語音提示、等回信、別台連到這台）：字串變了就說、沒了就撤回
    const barLook = useBarLook({ props, barMsg, usageShown })
    const toPsm = computed(() => (props.friend?.room === true || props.noBar ? props.friend?.psm ?? '' : headerPsm(props.friend?.psm)))
    // 僅顯示列在這裡打開終端時（#3113），下面的訊息區收起來；換夥伴就放開
    const waitTermOn = ref(false)
    watch(() => props.friend?.id, () => { waitTermOn.value = false })
    return { waitTermOn, usageV, usageShown, usageRecalc, usageSince, usageSinceReset, barMsg, barLook, bar, say, abEl, canReopen, reopenPartner, opHold, opRelease, opPressHold, opPressRelease, onOpNote, onOpRecord, confirmNote, stuckNoteText,  keyRowShown, pendingTerm, keysUsable, pressKey, copyScreen, copyNote, numberKeyList, urlRow, onUrlRow, openLogin, onRemoteScreen, lineRow, composeFocus, lcToolsOpen, lcTyping, openLcTools, onComposeFocus, onComposeBlur, camEl, openCamera, pickCamera, cameraMissed, cameraCancelled, canJump, jumpLabel, jumpMember, onSpk, isLine, lrows, clockLabel, sysLine, sentStateText, plusOpen, onToolbarClick, sendLabel, termCompose, inputPhase, waitSnap, onInputRefused, restoreDraft, tvEl, onTermUsed, rvEl, typingEndedNote, rinEl, setRemoteBar, remoteLive, mSwitch, mToggle, showMsgs, showTerm, TERM_BTN_MSG, TERM_BTN_TERM, paneTermShown, remoteTyping, canRemoteInput, typingShown, INPUT_LABEL, INPUT_TIP, canRemote, remoteOn, remoteShown, termBar, canTermView, termViewOn, termShown, termEntryView, toggleTerm, termViewName, termPartnerId, dupCloseLabel, closeDup, dupPressed, toPsm, displayOnly, composeLocked, DISPLAY_ONLY_TAG, actAt, tapMsg, replying, canReply, startReply, copyMsg, cancelReply, msgQuote, jumpTo, mention, menuEl, mentionMore, syncMore, MENTION_MORE_HINT, bodyHtml, onDraftInput, pickMention, onComposeKey, speakerAv, spkOff, spkVendorKey, isRoom, opsItems, groupItems, pickMenu, isVoiceMsg, showDictBtn, dictPhase, dictTip, dictClick, voiceView, voiceEdit, voiceRetry, voiceSend, shownBody,CALL_END_NOTE, showCallBtn, isAsn, isNotice, noticeDevOf, warn, loginText, renderMarkdown, onBodyClick, onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, onEnter, call, callActive, startCall, hangUp, micClick, msgKey, msgTier, msgStatusTip, readLabel, readTitle, spk, speaking, speakTip, speak, micTip, docEl, FILE_ACCEPT, formatBytes, STATUS, EMO, sideCol, side, composeHint, composeTitle, collapsed, classes, lay, barArrow, foldTip, draft, pickerOpen, nudgeCooling, msgsEl, composeEl, noteText, onScroll, showLatest, toLatest: scrollDown, scrollDown: followTail, emo, plain, initial, fmt, fmtDate, send, nudge, insertEmo, fileEl, shotOk, annot, startShot, annotDone, annotCancel, photoBusy, revealSaved, openSaved, pickPhoto, onPaste, viewer, viewerHere, viewerOpen, expired, openPhoto, saveViewer, closeViewer, stepViewer, swipeDown, swipeUp, swipeCancel, photoTitle,foldLocked, zoom, zoomer, pvStyle, pvTall, onPvLoad, imgsOf, filesOf, picState, picSrc, picBox, picActs, picNote, picBig, gridCellPx, attItems, fileItems, fileHint, actPhoto, useGrid, wantInline, NOTICE_SCREEN_LABEL }
  },
  template: CHATPANE_TEMPLATE,
}
