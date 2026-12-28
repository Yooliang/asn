import { openLink } from '../../core/tauri.mjs'
import { handleLinkClick } from '../markdown.mjs'
import { autoAvatarDataUrl, avatarSrc } from '../../avatar/avatar.mjs'
import { memberFace } from '../../rooms/groups.mjs'
import { findQuoted, quoteShown, replyTarget, splitQuote } from '../reply-quote.mjs'
import { keyDir } from '../../photo/photo-nav.mjs'
import { canCallPartner } from '../../mobile/mobile-call.mjs'
import { splitCallEnd } from '../../call/call-end.mjs'
import { dupCloseText, shownMine, splitDupMark } from '../../partner/dup-windows.mjs'
import { askResult, askUnsent, splitAsk } from '../../partner/ask-reply.mjs'
import { DICT_TIP, appendDictation } from '../../mobile/mobile-dictation.mjs'
import { buildNameHints } from '../../voice/stt-text.mjs'
import { statusTip, tierOf } from '../sent-status.mjs'
import { githubUrl, refOf, refRange, refTip } from '../msg-ref.mjs'
import { clearAndFocus, focusCompose, focusComposeOnOpen } from './focus.mjs'
import { codeOf, copyOut } from '../copy-actions.mjs'
import { NOTICE_CHAT_LEAD, noticeChatBody, noticeScreen } from '../../notice/notice.mjs'
import { createJumpLand } from '../jump-land.mjs'
import { selfNameIn } from '../../mobile/mobile-rooms.mjs'
import { keepScroll } from '../scrollback.mjs'
import { t } from '../../i18n/t.mjs'

const { nextTick, ref, watch, computed, onBeforeUnmount, onMounted } = Vue

export function usePaneTalk({
  props, emit, draft, draftKey, drafts, pickerOpen, replying, msgsEl, composeEl, isRoom, displayOnly, isNotice, scrollDown,
  getKeep, setKeep, holdFor, shotOk, viewer, stepViewer, closeViewer, tell, untell, fid, send
}) {
    function insertEmo(code) {
      draft.value = (draft.value ? draft.value + ' ' : '') + code
      pickerOpen.value = false
      focusCompose(composeEl)
    }
    // 語音輸入：辨識完的字接在輸入框後面讓人確認，不自動送出
    let micWrote = false
    const micText = text => {
      draft.value = appendDictation(draft.value, text)
      micWrote = true
    }
    function micClick() {
      if (props.voice) void props.voice.toggleMic(micText)
    }
    const micStop = note => { void props.voice?.cancelMicFor?.(micText, note) }
    let byHand = false
    const onBoxInput = e => { byHand = !e.target.value }
    watch(composeEl, (el, old) => { old?.removeEventListener('input', onBoxInput); el?.addEventListener('input', onBoxInput) }, { flush: 'post' })
    watch(draft, (text, was) => {
      if (was && !text) micStop(byHand ? '輸入框清空了，已停止錄音。' : '')
      byHand = false
    })
    watch(() => props.friend?.id, () => { micWrote = false; micStop() })
    onBeforeUnmount(() => micStop())
    watch(() => props.voice?.state.mic.phase, p => {
      if (p !== 'idle' || !micWrote) return
      micWrote = false
      focusCompose(composeEl)
    })
    const canReply = m => !isNotice.value && !!replyTarget(m, { friend: props.friend, meName: selfNameIn(props.friend, props.me), index: 0 })
    function startReply(m, i) {
      replying.value = replyTarget(m, { friend: props.friend, meName: selfNameIn(props.friend, props.me), index: i })
      focusCompose(composeEl)
    }
    function replyAgain(m) {
      const quote = splitQuote(m.text).quote
      if (!quote || (replying.value && draft.value.trim())) return
      const i = Number.isInteger(m.replySeq) ? props.log.findIndex(x => x.seq === m.replySeq) : findQuoted(props.log, props.log.length, quote, { meName: selfNameIn(props.friend, props.me) })
      if (i >= 0) startReply(props.log[i], i)
      else replying.value = { ...quote, shown: quoteShown(quote).text, seq: m.replySeq, mention: '' }
    }
    const actAt = ref(-1)
    function tapMsg(i, e) {
      if (e?.target?.closest?.('a,button,input,textarea,.quote,.msg-ref')) return
      actAt.value = actAt.value === i ? -1 : i
    }
    const cancelReply = () => clearAndFocus(replying, composeEl)
    const msgQuote = m => m?.reply ?? splitQuote(m?.text).quote
    const quoteTexts = new WeakMap()
    const whoSaid = () => ({ meName: selfNameIn(props.friend, props.me), nick: isRoom.value ? '' : props.friend?.nick })
    function quoteText(m, i) {
      const q = msgQuote(m), kept = quoteTexts.get(m)
      if (kept?.excerpt === q.excerpt && (kept.found || kept.first === props.log[0])) return kept.text
      const now = { excerpt: q.excerpt, first: props.log[0], ...quoteShown(q, props.log[findQuoted(props.log, i, q, whoSaid())]) }
      quoteTexts.set(m, now)
      return now.text
    }
    const noteFor = text => tell('jump_note', { text })
    const jumpLand = createJumpLand()
    onBeforeUnmount(() => jumpLand.stop())
    watch(() => props.friend?.id, () => jumpLand.stop())
    const landJump = el => {
      holdFor(1500)
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      jumpLand.start(msgsEl.value, el, { onActive: () => holdFor(400) })
      el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400)
    }
    const OLDER_TRIES = 8
    async function jumpTo(m, i) {
      const q = msgQuote(m)
      if (isRoom.value) {
        if (Number.isInteger(q?.seq)) return jumpToSeq(q.seq)
        noteFor('這則太舊，載不到。')
        return
      }
      return findOlder(() => { const now = props.log.indexOf(m); return findQuoted(props.log, now >= 0 ? now : i, q, whoSaid()) })
    }
    async function findOlder(find, { tries = OLDER_TRIES, past = () => false } = {}) {
      let at = find()
      if (at < 0 && props.loadOlder && props.friend) {
        const owner = fid()
        const box = msgsEl.value, mine = !getKeep() && !!box
        if (mine) setKeep({ top: box.scrollTop, h: box.scrollHeight })
        try {
          for (let n = 0; at < 0 && n < tries && !past(); n++) {
            let r
            try { r = await props.loadOlder(props.friend.id) } catch { r = { error: true } }
            await nextTick(); await new Promise(res => requestAnimationFrame(() => res()))
            if (fid() !== owner) return
            at = find()
            if (!r || r.error || (!r.added && !r.busy && !r.more)) break
          }
        } finally { if (mine) setKeep(null) }
      }
      const el = at >= 0 ? msgsEl.value?.querySelector(`[data-i="${at}"]`) : null
      if (!el) { noteFor('找不到原訊息，可能在更早的紀錄。'); return }
      untell('jump_note')
      landJump(el)
    }
    const flashEl = el => landJump(el)
    const SPOT_TRIES = 60
    async function goMessage({ seq, id, at }) {
      if (isRoom.value) return jumpToSeq(seq)
      const same = m => (id && (m?.id === id || m?.rid === id)) || (m?.k !== 'sys' && m?.t === at)
      if (!props.log.some(same)) noteFor(t('search.looking'))
      return findOlder(() => props.log.findIndex(same), { tries: SPOT_TRIES, past: () => props.log.length > 0 && props.log[0].t < at })
    }
    const seqEl = n => { const at = props.log.findIndex(m => m?.seq === n); return at >= 0 ? msgsEl.value?.querySelector(`[data-i="${at}"]`) : null }
    let jumpNo = 0
    async function jumpToSeq(n) {
      const owner = fid(), mineNo = ++jumpNo
      let el = seqEl(n)
      if (el) { untell('jump_note'); flashEl(el); return }
      const { hi } = refRange(props.log, props.friend?.lastSeq)
      if (hi && n > hi) { noteFor(`群組裡還沒有第 ${n} 則。`); return }
      if (!props.loadOlder || !props.friend) { noteFor('這則太舊，載不到。'); return }
      tell('jump_loading', { n })
      const box = msgsEl.value, mine = !getKeep() && !!box
      const was = mine ? { top: box.scrollTop, h: box.scrollHeight } : null
      if (mine) setKeep(was)
      let r
      try { r = await props.loadOlder(props.friend.id, { toSeq: n }) } catch { r = { error: true } }
      await nextTick(); await new Promise(res => requestAnimationFrame(() => res()))
      if (mine) setKeep(null)
      if (fid() !== owner || mineNo !== jumpNo) return
      el = seqEl(n)
      if (mine && !el) box.scrollTop = keepScroll(was.top, was.h, box.scrollHeight)
      if (el) { untell('jump_note'); flashEl(el) } else noteFor(r?.error ? '載入失敗，請稍後再試。' : '這則太舊，載不到。')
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
      pressTimer = setTimeout(() => { pressed = true; noteFor(refTip(r.kind, r.n, r.repo)) }, 500)
    }
    const onRefMove = ev => { if (pressAt && Math.hypot(ev.clientX - pressAt[0], ev.clientY - pressAt[1]) > 10) { clearTimeout(pressTimer); pressAt = null } }
    const onRefUp = () => { clearTimeout(pressTimer); pressAt = null }
    const onRefMenu = ev => { if (refOf(ev?.target)) ev.preventDefault() }
    const onRefKey = ev => { const r = refOf(ev?.target); if (r) { ev.preventDefault(); openRef(r) } }
    const spkOf = m => props.friend?.spk?.[m.fk] ?? null
    const spkOff = m => spkOf(m)?.off === true
    const spkVendorKey = m => String(spkOf(m)?.vendor ?? '') || 'other'
    const speakerAv = m => {
      const face = memberFace(m.fk, props.friend?.partners?.[m.fk])
      return face ? avatarSrc(face, { avatars: props.avatars }) : autoAvatarDataUrl(m.av)
    }
    const msgKey = (m, i) => (m.id ? String(m.id) : `${m.t}:${i}`)
    const msgTier = m => tierOf(m)
    const msgStatusTip = m => statusTip(m)
    const spk = computed(() => props.speakApi || props.voice)   // 喇叭鈕背後的念出功能：電腦是 voice，手機是 speakApi（同一顆鈕、同一份去格式規則）
    const speaking = (m, i) => !!spk.value && spk.value.state.tts.key === msgKey(m, i) && spk.value.state.tts.phase !== 'idle'
    const speakTip = (m, i) => (speaking(m, i) ? '停止念出' : '念出這則訊息')
    const speak = (m, i) => spk.value && spk.value.speak(msgKey(m, i), shownBody(m).text)
    const MIC_TIP = { starting: '準備麥克風…按一下取消', recording: '聆聽中…停頓一下就出字，按一下結束（Esc 取消）', recognizing: '辨識中…按一下取消' }
    const micTip = computed(() => MIC_TIP[props.voice?.state.mic.phase] || '語音輸入（按一下開始說話）')
    // ---- 通話（#99）：每個面板自己一個通話；回信到達（log 變多）時交給通話念出來。換夥伴、切走分頁、關掉面板都自動掛斷 ----
    const call = props.callApi?.newCall ? props.callApi.newCall({ hints: () => buildNameHints(props.friend, props.hintNames), friendId: () => props.friend?.id }) : props.voice?.newCall ? props.voice.newCall({ send: (t, o) => emit('send', t, o), hints: () => buildNameHints(props.friend, props.hintNames) }) : null
    const showCallBtn = computed(() => !!props.callApi && !!call && !isNotice.value && canCallPartner(props.friend))   // 手機：工具列的「通話」鈕，只有 AI 夥伴才有
    const callActive = computed(() => !!call && call.state.active)
    const startCall = () => { if (call && !call.state.active) void call.start(props.log) }
    const hangUp = () => { if (call) void call.end() }
    let releaseCall = null, phoneCallShown = false
    const phoneCallChanged = on => {
      if (!props.callApi) return
      phoneCallShown = on
      props.callApi.keepAwake?.(on)
      releaseCall?.()
      releaseCall = on ? props.callApi.holdBack?.(hangUp) ?? null : null
      if (on) props.speakApi?.stop?.()
    }
    if (call) {
      watch(callActive, a => { emit('call-state', a); phoneCallChanged(a) })   // 分開模式：對話視窗廣播給名單視窗，通話中不重複自動念
      watch([() => props.log, () => props.log.length], () => call.onLog(props.log))
      watch(() => props.friend?.id, () => { void call.end() })
      watch(() => props.viewActive ?? props.active, a => { if (!a) void call.end() })
      onBeforeUnmount(() => {
        void call.end()
        if (!phoneCallShown) return
        emit('call-state', false)
        phoneCallChanged(false)
      })
    }
    // ---- 語音輸入（手機）：邊講邊放進輸入框，不自動送出；通話中不給按（外殼的事件接收者只有一個） ----
    let dictShown = null, releaseBack = null, dictKey = ''
    const dictBase = ref(''), voiceOpen = ref(false)
    const dictEdited = () => dictShown !== null && drafts.read(dictKey) !== dictShown
    const dictShow = text => {
      if (dictShown === null || dictEdited()) return false
      dictShown = appendDictation(dictBase.value, text)
      drafts.write(dictKey, dictShown)
      return true
    }
    const dict = props.dictApi?.newDictation ? props.dictApi.newDictation({
      hints: () => buildNameHints(props.friend, props.hintNames),
      onText: text => dictShow(text),
    }) : null
    const showDictBtn = computed(() => !!dict)
    const showMicBtn = computed(() => !!props.voice && props.voice.listens !== false)
    const dictPhase = computed(() => dict?.state.phase || 'idle')
    const dictTip = computed(() => DICT_TIP[dictPhase.value] || DICT_TIP.idle)
    const startDictation = () => { dictKey = draftKey.value; dictBase.value = dictShown = draft.value; void dict.start() }
    const closeVoice = ({ focus = false } = {}) => {
      if (!voiceOpen.value) return
      voiceOpen.value = false
      dict.stop()
      releaseBack?.()
      releaseBack = null
      props.dictApi.keepAwake?.(false)
      if (focus) focusCompose(composeEl)
    }
    const dictClick = () => {
      if (!dict || callActive.value || voiceOpen.value) return
      composeEl.value?.blur()
      voiceOpen.value = true
      releaseBack = props.dictApi.holdBack?.(() => closeVoice()) ?? null
      props.dictApi.keepAwake?.(true)
      startDictation()
    }
    const voiceEdit = () => closeVoice({ focus: true })
    const voiceRetry = () => { if (voiceOpen.value && dict.state.phase === 'idle') startDictation() }
    const voiceSend = () => {
      if (!voiceOpen.value) return
      closeVoice()
      send()
    }
    const voiceView = computed(() => {
      if (!voiceOpen.value) return null
      const { phase, done: heardDone, levels, note, reconnecting } = dict.state
      const text = draft.value, confirmed = appendDictation(dictBase.value, heardDone)
      const at = phase === 'listening' && text.startsWith(confirmed) ? confirmed.length : text.length
      return { phase, levels, note, reconnecting, confirmed: text.slice(0, at), partial: text.slice(at) }
    })
    if (dict) {
      watch(draft, () => { if (dictEdited()) closeVoice() })
      watch(() => dict.state.interrupted, gone => { if (gone) closeVoice() })
      watch(() => props.friend?.id, () => closeVoice())
      watch(() => props.viewActive ?? props.active, a => { if (!a) closeVoice() })
      onBeforeUnmount(() => closeVoice())
    }
    // 對方（通話對象）回信最後一行的結束記號不顯示在對話裡，改顯示一行小提示
    // 同名兩個視窗的說明（#584）：記號行改成「關掉」按鈕；自己寄出的關閉指令改顯示白話
    const shownBody = m => {
      const b = m?.k === 'them' ? splitCallEnd(m.text) : { text: shownMine(m?.text), ends: false }
      const d = m?.k === 'them' && !isRoom.value ? splitDupMark(b.text) : { text: b.text, wins: [] }
      const { text: body, ask } = m?.k !== 'them' || isRoom.value || isNotice.value ? { text: splitQuote(d.text).body, ask: null } : splitAsk(splitQuote(d.text).body)
      const chat = isNotice.value ? noticeChatBody(m) : null
      if (chat) return { ...b, text: [chat.title, chat.rest, NOTICE_CHAT_LEAD].filter(Boolean).join('\n\n'), screen: chat.screen, dup: d.wins, ask: null }
      return { ...b, text: isNotice.value ? noticeScreen(body)?.markdown ?? body : body, screen: '', dup: d.wins, ask }
    }
    const noting = computed(() => [props.voice?.state, call?.state, dict?.state].find(s => s?.note))
    const noted = computed(() => noting.value?.note || ''), readError = computed(() => spk.value?.state.tts.error || '')
    const readLast = ref(!noted.value)
    watch(readError, t => { if (t) readLast.value = true }, { flush: 'sync' })
    watch(noted, t => { if (t) readLast.value = false }, { flush: 'sync' })
    const voiceNote = computed(() => (readLast.value ? readError.value : noted.value))
    const voiceFail = computed(() => (readLast.value ? readError.value !== '' : noting.value?.noteFail === true))
    const dupDone = ref(new Set())
    const closeDup = (m, i, w) => {
      if (displayOnly.value) return
      dupDone.value = new Set(dupDone.value).add(msgKey(m, i))   // 同一則說明只按一次，免得連關兩個
      emit('send', dupCloseText(w.pid))
    }
    const dupPressed = (m, i) => dupDone.value.has(msgKey(m, i))
    const askSent = ref(new Map())
    const askView = m => {
      const { ask } = shownBody(m)
      return { result: askResult(props.log, m, ask), disabled: displayOnly.value || askSent.value.has(ask.id) || askUnsent(props.log, ask) }
    }
    const answerAsk = (m, kind) => {
      const { ask } = shownBody(m)
      if (askView(m).disabled) return
      askSent.value = new Map(askSent.value).set(ask.id, ask.say[kind])
      emit('send', ask.say[kind])
    }
    watch(() => props.log.length, () => { askSent.value = new Map([...askSent.value].filter(([, said]) => !props.log.some(x => x?.k !== 'them' && x?.text === said))) }, { flush: 'post' })
    watch(() => props.friend?.id, () => { askSent.value = new Map() })
    const takeCompose = () => { if (props.active) focusComposeOnOpen(composeEl) }
    onMounted(() => {
      scrollDown()
      if (composeEl.value) takeCompose()
      else { const later = watch(composeEl, el => { if (el) { later.stop(); takeCompose() } }, { flush: 'post' }) }
      if (props.shotApi) props.shotApi.supported().then(v => { shotOk.value = v === true }).catch(() => {})
      window.addEventListener('keydown', onKey)
    })
    // Esc：先關放大的照片；沒有的話取消語音輸入（準備中／錄音中／辨識中，只有目前看得到的面板處理）
    function onKey(e) {
      // 大圖開著才攔方向鍵（輸入框裡的方向鍵不攔）；關著時、看文件時（左右鍵要能捲寬的表格與程式碼）一律不碰
      if (viewer.value) {
        const dir = keyDir(e)
        if (dir && !viewer.value.doc) { e.preventDefault(); void stepViewer(dir, '鍵盤'); return }
      }
      if (e.key !== 'Escape') return
      if (voiceOpen.value) { closeVoice(); return }
      if (viewer.value) { closeViewer(); return }
      if (props.active && props.voice && props.voice.state.mic.phase !== 'idle') { e.preventDefault(); void props.voice.cancelMic() }
    }
    onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
    const docEl = ref(null)
    const copyMsg = m => copyOut(shownBody(m).text, { tell })
    const onBodyClick = ev => {
      const code = codeOf(ev?.target)
      if (code !== null) { ev.preventDefault?.(); void copyOut(code, { tell }); return }
      const r = refOf(ev?.target)
      if (r) { ev.preventDefault?.(); if (pressed) { pressed = false; return } openRef(r); return }
      handleLinkClick(ev, url => openLink(url))
    }
    return {
      insertEmo, micClick, canReply, startReply, replyAgain, actAt, tapMsg, cancelReply, msgQuote, quoteText, jumpTo, goMessage,
      onRefDown, onRefMove, onRefUp, onRefMenu, onRefKey, spkOff, spkVendorKey, speakerAv, msgKey, msgTier,
      msgStatusTip, spk, speaking, speakTip, speak, micTip, call, showCallBtn, callActive, startCall, hangUp,
      showDictBtn, showMicBtn, dictPhase, dictTip, dictClick, voiceView, voiceEdit, voiceRetry, voiceSend, shownBody, voiceNote, voiceFail, closeDup, dupPressed, askView, answerAsk, docEl,
      onBodyClick, copyMsg
    }
}
