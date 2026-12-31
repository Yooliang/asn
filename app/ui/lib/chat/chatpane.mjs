import { renderMarkdown } from './markdown.mjs'
import { EMO, emo, fmt, fmtDate, initial, plain } from './text.mjs'
import { AsnAvatar } from '../avatar/avatar-badge.mjs'
import { AsnAskBox } from '../../parts/ask-box.mjs'
import { AsnDoing, AsnDoingDone } from '../../parts/doing.mjs'
import { AsnHandoverCard } from '../../parts/handover-card.mjs'
import { handoverDue } from '../account/context-usage.mjs'
import { UI_KIT } from '../core/ui-kit.mjs'
import { QUOTE_PREFIX } from './reply-quote.mjs'
import { MENTION_MORE_HINT } from './mention.mjs'
import { FILE_ACCEPT, formatBytes, photoTitle } from '../photo/photo.mjs'
import { useGrid } from '../photo/photo-inline.mjs'
import { AttActions } from '../photo/att-actions.mjs'
import { AttPhoto } from '../photo/att-photo.mjs'
import { UNSENT_ACTS, UNSENT_TEXT } from './unsent.mjs'
import { AttPending } from '../photo/att-pending.mjs'
import { Annotator } from '../photo/annotator.mjs'
import { ActionBar } from './actionbar.mjs'
import { LineIcon } from './line-icons.mjs'
import { TermView } from '../term/term-view.mjs'
import { RemoteView } from '../term/term-remote.mjs'
import { RemoteInput, INPUT_LABEL, INPUT_TIP } from '../term/term-remote-input.mjs'
import { TERM_BTN_MSG, TERM_BTN_TERM } from '../term/term-entry.mjs'
import { viewedBarLine } from '../term/term-viewed.mjs'
import { headerPsm } from '../tasks/tasks.mjs'
import { CallView } from '../call/call-view.mjs'
import { ConfirmCards } from '../rooms/group-sheet.mjs'
import { AsnCardSubmit } from '../../parts/card-submit.mjs'
import { readLabel, readTitle, selfNameIn } from '../mobile/mobile-rooms.mjs'
import { CALL_END_NOTE } from '../call/call-end.mjs'
import { AskReply } from '../partner/ask-reply.mjs'
import { dupCloseLabel } from '../partner/dup-windows.mjs'
import { isVoiceMsg } from '../voice/voice-mark.mjs'
import { NOTICE_SCREEN_LABEL, noticeDevOf } from '../notice/notice.mjs'
import { DISPLAY_ONLY_TAG } from '../partner/display-only.mjs'
import { clockLabel, sentStateText, sysLine } from './line-chat.mjs'
import { STATUS_LABEL } from '../partner/partner-status.mjs'
import { usePaneTerm } from './chatpane/pane-term.mjs'
import { usePaneCompose } from './chatpane/pane-compose.mjs'
import { usePanePhoto } from './chatpane/pane-photo.mjs'
import { usePaneTalk } from './chatpane/pane-talk.mjs'
import { usePaneDoing } from './chatpane/pane-doing.mjs'
import { usePaneUsage } from './chatpane/pane-usage.mjs'
import { useBarLook, useBarSources, usePaneBar } from './chatpane/pane-bar.mjs'
import { PANE_MENU_PROPS, usePaneMenu } from './chatpane/pane-menu.mjs'
import { useComposeBack } from './chatpane/pane-compose-back.mjs'
import { MsgMenu } from './msg-menu.mjs'
import { UsageBar } from '../usage/usage-bar.mjs'
import { CHATPANE_PROPS } from './chatpane/props.mjs'
import { CHATPANE_TEMPLATE } from './chatpane/template.mjs'
import { OpenWaitPane } from '../term/open-wait-pane.mjs'
import { TermKeyArea } from '../term/term-key-area.mjs'
import { VoiceScreen } from '../../parts/voice-screen.mjs'

const { computed, nextTick, ref, watch } = Vue
const STATUS = STATUS_LABEL

const LivePart = { name: 'LivePart', setup: (_, { slots }) => () => slots.default() }

export const ChatPane = {
  name: 'ChatPane',
  components: { ...UI_KIT, LivePart, UsageBar, Annotator, ActionBar, CallView, ConfirmCards, AsnCardSubmit, AsnAvatar, AsnAskBox, AskReply, AsnDoing, AsnDoingDone, AsnHandoverCard, TermView, RemoteView, RemoteInput, AttActions, AttPhoto, AttPending, OpenWaitPane, TermKeyArea, VoiceScreen, MsgMenu, LineIcon },
  props: { ...CHATPANE_PROPS, ...PANE_MENU_PROPS, askBox: { type: Object, default: null }, askBody: { type: Object, default: null }, handover: { type: Function, default: null }, handoverBusy: { type: Boolean, default: false } },
  emits: ['send', 'nudge', 'toggle-dp', 'attach', 'call-state', 'group-decide', 'group-card-submit', 'group-card-skip', 'group-menu', 'room-retry', 'unsent', 'remote-started', 'remote-ended', 'back', 'op-hold', 'op-release', 'usage-open', 'urls-open', 'bar-record', 'viewed-stop', 'ask-open', 'viewer'],
  setup(props, { emit }) {
    const { bar, say, tell, untell, barMsg, fid } = usePaneBar({ props, emit })
    const {
      draft, draftKey, drafts, pickerOpen, nudgeCooling, plusOpen, onToolbarClick, replying, msgsEl, composeEl, onOpNote, onOpRecord, opLine,
      opHold, opRelease, opPressHold, opPressRelease, isRoom, opsItems, groupItems, pickMenu, isAsn,
      termViewName, termPartnerId, termEntryView, canTermView, termViewOn, termShown, canRemote,
      remoteOn, remoteShown, remoteTyping, remoteBar, rinEl, setRemoteBar, canRemoteInput,
      typingShown, paneTermShown, remoteLive, rvEl, typingEndedNote, inputPhase, onInputRefused,
      mSwitch, mToggle, showMsgs, showTerm, termBar, toggleTerm, showWaiting, sideCol
    } = usePaneTerm({ props, emit, bar, tell, untell })
    const {
      composeLocked, tvEl, onTermUsed, abEl, canReopen, reopenPartner, termCompose, composeHint, composeTitle, sendLabel,
      collapsed, classes, side, displayOnly, loginText, isNotice, warn, barArrow, foldLocked, foldTip, lay,
      isLine, lineRow, lrows, rkeys, scrollDown, followTail, showLatest, getKeep, setKeep, holdFor, waitBusy, holdOlder, noteText, olderFailed, retryOlder, onScroll, onRemoteScreen,
      keyRowShown, pendingTerm, keysUsable, pressKey, waitSnap, numberKeyList, urlRow, onUrlRow, copyNote, copyScreen, openLogin,
      restoreDraft, send, mention, menuEl, mentionMore, syncMore, bodyHtml, composeFocus, lcToolsOpen,
      lcTyping, openLcTools, onComposeFocus, onComposeBlur, onDraftInput, pickMention, onComposeKey, onEnter,
      nudge, tipEl, tipRoom
    } = usePaneCompose({
      props, emit, draft, draftKey, drafts, pickerOpen, nudgeCooling, plusOpen, replying, msgsEl, composeEl, isRoom,
      termViewName, termShown, remoteShown, remoteTyping, remoteBar, rinEl, canRemoteInput, typingShown,
      typingEndedNote, inputPhase
    })
    const {
      fileEl, photoBusy, pickPhoto, camEl, openCamera, pickCamera, cameraMissed, cameraCancelled, onPaste, shotOk,
      annot, annotEl, startShot, annotDone, annotCancel, viewer, viewerHere, viewerOpen, zoom, zoomer, pvStyle, pvTall, onPvLoad, expired, revealSaved, openSaved,
      wantInline, imgsOf, filesOf, picState, picSrc, picBox, picWhy, picActs, picNote, picBig, gridCellPx, attItems, fileItems, fileHint, isSaving,
      actPhoto, openPhoto, stepViewer, swipeDown, swipeUp, swipeCancel, saveViewer, closeViewer, holdViewer, dropWhy, dropFiles,
      pendingHere, onPendAct, onPendNoPrev, onPendSize
    } = usePanePhoto({ props, emit, draft, draftKey, drafts, pickerOpen, replying, msgsEl, composeEl, tell, untell, fid, termCompose, scrollDown, followTail })
    const {
      insertEmo, micClick, canReply, startReply, replyAgain, actAt, tapMsg, cancelReply, msgQuote, quoteText, jumpTo,
      onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, spkOff, spkVendorKey, speakerAv, msgKey, msgTier,
      msgStatusTip, spk, speaking, speakTip, speak, micTip, call, showCallBtn, callActive, startCall, hangUp,
      showDictBtn, showMicBtn, dictPhase, dictTip, dictClick, voiceView, voiceEdit, voiceRetry, voiceSend, shownBody, voiceNote, voiceFail, closeDup, dupPressed, askView, answerAsk, docEl,
      onBodyClick, copyMsg
    } = usePaneTalk({
      props, emit, draft, draftKey, drafts, pickerOpen, replying, msgsEl, composeEl, isRoom, displayOnly, isNotice,
      getKeep,setKeep, holdFor, waitBusy, shotOk, viewer, stepViewer, closeViewer, tell, untell, fid, send
    })
    useComposeBack({ props, plusOpen, pickerOpen })
    const onUnsent = (m, key) => {
      if (key === 'edit') { replyAgain(m); drafts.back(draftKey.value, shownBody(m).text); void nextTick(() => composeEl.value?.focus()) }
      emit('unsent', m.n, key === 'edit' ? 'remove' : key)
    }
    const paneMenu = { ...usePaneMenu({ props, draft, replying, composeEl, isRoom, canReply, startReply, copyMsg, shownBody, bodyHtml, lay, isLine, tell }), UNSENT_ACTS, UNSENT_TEXT, onUnsent }
    const meName = computed(() => selfNameIn(props.friend, props.me))
    const canJump = m => !!(isRoom.value && props.openMember && m && m.k === 'them' && m.fk)
    const jumpLabel = m => `開啟和 ${plain(m.who || props.friend?.nick || '')} 的對話`
    function jumpMember(key) {
      if (!key || !props.openMember) return
      let ok = false
      try { ok = props.openMember(key, props.friend?.partners?.[key]) !== false } catch { ok = false }
      if (!ok) tell('member_not_friend')
    }
    function onSpk(m, ev) { if (!canJump(m)) return; ev?.stopPropagation(); ev?.preventDefault(); jumpMember(m.fk) }
    const { usageV, usageShown, usageRecalc, usageSince, usageSinceReset } = usePaneUsage({ props, isRoom, isNotice, tell })
    const viewedLine = computed(() => viewedBarLine(props.beingViewed))
    useBarSources({ tell, untell, fid, opLine, voiceNote, voiceFail, showWaiting, visible: remoteLive, viewedLine })
    const barLook = useBarLook({ props, barMsg, usageShown })
    const toPsm = computed(() => (props.friend?.room === true || props.noBar ? props.friend?.psm ?? '' : headerPsm(props.friend?.psm)))
    const handoverShown = computed(() => !props.askBox && typeof props.handover === 'function' && !isAsn.value && handoverDue(props.friend))
    const handoverBusy = computed(() => props.handoverBusy === true)
    watch(handoverShown, on => { if (on) nextTick(() => followTail()) })
    const paneDoing = usePaneDoing({ props, followTail })
    const waitTermOn = ref(false)
    watch(() => props.friend?.id, () => { waitTermOn.value = false })
    return { ...paneMenu, ...paneDoing, meName, handoverShown, handoverBusy, waitTermOn, usageV, usageShown, usageRecalc, usageSince, usageSinceReset, barMsg, barLook, bar, say, abEl, canReopen, reopenPartner, opHold, opRelease, opPressHold, opPressRelease, onOpNote, onOpRecord, keyRowShown, pendingTerm, keysUsable, pressKey, copyScreen, copyNote, numberKeyList, urlRow, onUrlRow, openLogin, onRemoteScreen, lineRow, composeFocus, lcToolsOpen, lcTyping, openLcTools, onComposeFocus, onComposeBlur, camEl, openCamera, pickCamera, cameraMissed, cameraCancelled, canJump, jumpLabel, jumpMember, onSpk, isLine, lrows, rkeys, clockLabel, sysLine, sentStateText, plusOpen, onToolbarClick, sendLabel, termCompose, inputPhase, waitSnap, onInputRefused, restoreDraft, tvEl, onTermUsed, rvEl, typingEndedNote, rinEl, setRemoteBar, remoteLive, mSwitch, mToggle, showMsgs, showTerm, TERM_BTN_MSG, TERM_BTN_TERM, paneTermShown, remoteTyping, canRemoteInput, typingShown, INPUT_LABEL, INPUT_TIP, canRemote, remoteOn, remoteShown, termBar, canTermView, termViewOn, termShown, termEntryView, toggleTerm, termViewName, termPartnerId, dupCloseLabel, closeDup, dupPressed, askView, answerAsk, toPsm, displayOnly, composeLocked, DISPLAY_ONLY_TAG, actAt, tapMsg, replying, canReply, startReply, copyMsg, cancelReply, msgQuote, quoteText, jumpTo, mention, menuEl, mentionMore, syncMore, MENTION_MORE_HINT, bodyHtml, onDraftInput, pickMention, onComposeKey, speakerAv, spkOff, spkVendorKey, isRoom, opsItems, groupItems, pickMenu, isVoiceMsg, showDictBtn, dictPhase, dictTip, dictClick, voiceView, voiceEdit, voiceRetry, voiceSend, shownBody,CALL_END_NOTE, showCallBtn, isAsn, isNotice, noticeDevOf, warn, loginText, renderMarkdown, onBodyClick, onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, onEnter, call, callActive, startCall, hangUp, micClick, msgKey, msgTier, msgStatusTip, readLabel, readTitle, spk, speaking, speakTip, speak, micTip, docEl, FILE_ACCEPT, formatBytes, STATUS, EMO, sideCol, side, composeHint, composeTitle, collapsed, classes, lay, barArrow, foldTip, draft, pickerOpen, nudgeCooling, msgsEl, composeEl, noteText, olderFailed, retryOlder, onScroll, holdOlder, showLatest, toLatest: scrollDown, scrollDown: followTail, emo, plain, initial, fmt, fmtDate, send, nudge, insertEmo, fileEl, shotOk, annot, annotEl, startShot, annotDone, annotCancel, photoBusy, revealSaved, openSaved, pickPhoto, onPaste, viewer, viewerHere, viewerOpen, expired, openPhoto, saveViewer, closeViewer, holdViewer, stepViewer, swipeDown, swipeUp, swipeCancel, photoTitle,foldLocked, zoom, zoomer, pvStyle, pvTall, onPvLoad, imgsOf, filesOf, picState, picSrc, picBox, picWhy, picActs, picNote, picBig, gridCellPx, attItems, fileItems, fileHint, isSaving, actPhoto, useGrid, wantInline, NOTICE_SCREEN_LABEL, dropWhy, dropFiles, pendingHere, onPendAct, onPendNoPrev, onPendSize, showMicBtn, tipEl, tipRoom }
  },
  template: CHATPANE_TEMPLATE,
}
