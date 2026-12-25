import { CALL_MARKER, CALL_SPEAK_MAX, ECHO_GUARD_MS, REPLY_TIMEOUT_MS, logKey, makeRefresh } from '../call/call-session.mjs'
import { namesJsonOf, normalize } from '../voice/stt-text.mjs'
import { phoneSttLangTag } from '../voice/voice-prefs.mjs'
import { speakableText } from '../voice/tts-player.mjs'
import { speechSegments } from '../voice/speech-split.mjs'
import { engineKey } from '../roster/tabs.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'
import { isAsnWindow } from '../roster/roster.mjs'
import { isDisplayOnly } from '../partner/display-only.mjs'
import { CALL_END_NOTE, splitCallEnd } from '../call/call-end.mjs'
import { createMicPermission } from '../voice/mic-permission.mjs'
import { setNote } from '../voice/voice-note.mjs'
import { DICT_STALL_MS, DICT_VOICE_LEVEL, DICT_VOICE_MIN, DICT_VOICE_STALL_MAX_MS, DICT_VOICE_STALL_MS } from './mobile-dictation.mjs'

export const MOBILE_PHASE_TEXT = {
  starting: '準備中…',
  listening: '聽你說…',
  sending: '傳送中…',
  waiting: '等回覆中…',
  speaking: '念出中…',
}
export const MIC_DENIED_TEXT = '沒有麥克風權限，不能通話。請到手機的「設定」→「應用程式」→「ASN」→「權限」，允許使用麥克風。'
export const NO_RECOGNIZER_TEXT = '這支手機沒有內建的語音辨識服務，不能通話。'
export const BACKGROUND_TEXT = '通話已結束（螢幕關閉或切到其他程式）。'
export const PERM_TIMEOUT_MS = 120_000   // 等使用者回答權限詢問
export const MAX_SILENT = 20             // 連續這麼多次都沒聽到話，就當作沒人了，自動結束
export const MAX_ERRORS = 3              // 連續這麼多次辨識出錯（連線、其他），自動結束
export const RELISTEN_MS = 250           // 一句聽完（或沒聽到）到重新開始聽之間隔多久
export const BUSY_RELISTEN_MS = 700
export const SPEAK_DOG_BASE_MS = 30_000  // 念出的保險計時：外殼一直沒回報念完時，不讓通話卡在「念出中」
export const SPEAK_DOG_PER_CHAR_MS = 400

/** 只有 AI 夥伴能通話：人、ASN 程式本身、還在開的、離線的都不行（離線的信只會留在收發室，等不到回覆） */
export function canCallPartner(friend) {
  if (!friend || friend.pending) return false
  if (isAsnWindow(friend) || isDisplayOnly(friend)) return false
  if (friend.status === 'offline') return false
  return engineKey(friend) !== 'other'   // 沒有已知的 AI 引擎＝不是 AI 夥伴
}

const KIND_NOTE = {
  network: '語音辨識連不上網路，通話已結束。',
  language: '這支手機的語音辨識不支援所選的語言，通話已結束。請在設定 → 提醒與聲音換一個語言。',
  other: '語音辨識出了問題，通話已結束。',
  busy: '語音辨識服務忙碌中，通話已結束。',
}
export const SILENT_END_TEXT = '很久沒聽到聲音，通話已結束。'
export const NOISY_END_TEXT = '一直有聲音卻聽不出說話的內容，通話已結束。'

export function createMobileCall({
  native, send, lang = () => 'zh', reactive = x => x,
  setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id),
  setTick = (f, ms) => setInterval(f, ms), clearTick = id => clearInterval(id), now = () => Date.now(), log = () => {},
  canStart = () => '',
  hints = () => [],   // 這次通話要偏向的名字（通話對象＋名單上的夥伴）；每次開始聽時現取，交給外殼（安卓 13 以上才會用）
}) {
  const state = reactive({ active: false, phase: 'idle', muted: false, seconds: 0, note: '', noteFail: false, level: 0, heard: '', reply: '' })
  let gen = 0, t0 = 0, tick = null, unsub = null
  let listening = false, sending = false, awaiting = 0, guard = false
  let silent = 0, errors = 0, busyCount = 0, spoken = 0
  let sentCalls = 0, closing = false   // sentCalls：這次通話已寄出幾封語音信（對方的結束記號只認這之後的回信）；closing：對方要掛斷，念完就結束
  const outstanding = new Set()
  let seen = new Set()
  let relistenTimer = null, guardTimer = null, replyTimer = null, speakDog = null
  const perm = createMicPermission({ native, setTimer, clearTimer, timeoutMs: PERM_TIMEOUT_MS })   // 等使用者回答麥克風權限（跟語音輸入共用）

  const speakingNow = () => outstanding.size > 0
  const refresh = makeRefresh(state, () => t0, () => (speakingNow() ? 'speaking' : sending ? 'sending' : awaiting > 0 ? 'waiting' : 'listening'))
  const canListen = () => state.active && !!t0 && !state.muted && !closing && !speakingNow() && !guard && !sending && awaiting === 0 && !relistenTimer

  let stallTimer = null, voiceTimer = null, voiceWait = DICT_VOICE_STALL_MS, voiced = 0, partial = ''
  const armStall = () => { clearTimer(stallTimer); stallTimer = setTimer(() => { stallTimer = null; stalled(true) }, DICT_STALL_MS) }
  const armVoice = () => { clearTimer(voiceTimer); voiced = 0; voiceTimer = setTimer(() => { voiceTimer = null; voiceCheck() }, voiceWait) }
  function voiceCheck() {
    if (!listening) return
    if (voiced < DICT_VOICE_MIN) return armVoice()
    voiceWait = Math.min(voiceWait * 2, DICT_VOICE_STALL_MAX_MS)
    stalled(false)
  }
  function stalled(quiet) {
    if (!listening) return
    const heard = partial
    stopListening()
    log(`通話辨識${heard ? '聽到一半' : ''}沒有新的字，重新開始聽`)
    if (normalize(heard)) return void handleResult(heard, gen)
    silent++
    silentCheck(quiet ? SILENT_END_TEXT : NOISY_END_TEXT)
  }
  const disarm = () => { clearTimer(stallTimer); clearTimer(voiceTimer); stallTimer = voiceTimer = null }

  function listenIfDue() {
    if (listening || !canListen()) return
    listening = true; partial = ''
    try { native.listen(namesJsonOf(hints), false, phoneSttLangTag(lang())) } catch (e) { listening = false; log(`通話開始聽失敗：${e?.message}`); return }
    armStall(); armVoice()
  }
  function stopListening() {
    disarm()
    if (!listening) return
    listening = false
    state.level = 0
    try { native.stopListen() } catch (e) { log(`通話停止聽失敗：${e?.message}`) }
  }
  const relistenSoon = ms => {
    clearTimer(relistenTimer)
    relistenTimer = setTimer(() => { relistenTimer = null; listenIfDue() }, ms)
  }

  async function handleResult(raw, my) {
    const text = normalize(raw)
    if (!text) { silent++; return silentCheck() }
    silent = 0; errors = 0; busyCount = 0
    setNote(state, ''); state.heard = text
    sending = true; awaiting++; sentCalls++
    clearTimer(replyTimer)
    replyTimer = setTimer(() => { awaiting = 0; setNote(state, '對方還沒回信，你可以繼續說。'); refresh(); relistenSoon(RELISTEN_MS) }, REPLY_TIMEOUT_MS)
    refresh()
    try { await send(`${CALL_MARKER}\n${text}`, { voice: true }) } catch (e) {
      if (my !== gen) return
      awaiting = Math.max(0, awaiting - 1); clearTimer(replyTimer)
      setNote(state, `寄不出去：${e?.message || '失敗'}`, true)
    }
    if (my !== gen) return
    sending = false
    refresh(); relistenSoon(RELISTEN_MS)
  }
  function silentCheck(note = SILENT_END_TEXT) {
    if (silent >= MAX_SILENT) { setNote(state, note); void end({ keepNote: true }); return }
    relistenSoon(RELISTEN_MS)
  }

  function onError(kind) {
    switch (kind) {
      case 'silence': silent++; return silentCheck()
      case 'denied': setNote(state, MIC_DENIED_TEXT, true); void end({ keepNote: true }); return
      case 'language': setNote(state, KIND_NOTE.language, true); void end({ keepNote: true }); return
      case 'busy':
        if (++busyCount > 5) { setNote(state, KIND_NOTE.busy); void end({ keepNote: true }); return }
        return relistenSoon(BUSY_RELISTEN_MS)
      default:   // network、other
        if (++errors >= MAX_ERRORS) { setNote(state, KIND_NOTE[kind] || KIND_NOTE.other); void end({ keepNote: true }); return }
        return relistenSoon(BUSY_RELISTEN_MS)
    }
  }

  function speakDone() {
    clearTimer(speakDog); speakDog = null
    stopListening()
    guard = true
    clearTimer(guardTimer); guardTimer = setTimer(() => { guard = false; refresh(); listenIfDue() }, ECHO_GUARD_MS)
    refresh()
    maybeFinish()
  }
  /** 對方要掛斷：最後一句念完（或沒有可念的）就結束通話 */
  function maybeFinish() {
    if (closing && state.active && !speakingNow()) { setNote(state, CALL_END_NOTE); void end({ keepNote: true }) }
  }

  function onEvent(e) {
    if (!e || typeof e !== 'object') return
    const my = gen
    switch (e.t) {
      case 'perm': perm.answer(e.granted === true); return
      case 'level':
        if (!state.active || state.muted || !listening) return
        state.level = Math.max(0, Math.min(1, Number(e.v) || 0))
        if (state.level >= DICT_VOICE_LEVEL) voiced++
        return
      case 'partial': {
        if (!state.active || !listening || !e.text) return
        const text = String(e.text)
        if (text !== partial) { partial = text; voiceWait = DICT_VOICE_STALL_MS; armVoice() }
        armStall()
        state.heard = text; return
      }
      case 'result':
        if (!listening) return
        listening = false; state.level = 0; disarm()
        void handleResult(e.text, my); return
      case 'error':
        if (!listening) return
        listening = false; state.level = 0; disarm()
        if (state.active) onError(e.kind); return
      case 'tts-done':
        if (!outstanding.delete(e.id)) return
        if (!speakingNow()) speakDone()
        return
      case 'tts-error':
        setNote(state, `念不出來：${plainMessage(e, '語音合成失敗')}`, true)
        outstanding.clear(); try { native.stopSpeak() } catch { /* 已停 */ }
        speakDone(); return
      case 'background': if (state.active) { setNote(state, BACKGROUND_TEXT); void end({ keepNote: true }) } return
      default:
    }
  }

  /** 對話記錄有變就呼叫：新到的「對方」訊息念出來（已看過的不重念） */
  function onLog(entries) {
    if (!state.active || !t0) return
    let fresh = false
    for (const m of entries ?? []) {
      if (m?.k !== 'them') continue
      const key = logKey(m)
      if (seen.has(key)) continue
      seen.add(key)
      const cut = splitCallEnd(m.text)
      const text = cut.text.trim()
      if (cut.ends && sentCalls > 0) closing = true   // 通話對象回覆通話中的信、最後一行是結束記號：念完掛斷
      if (!text) continue
      fresh = true
      awaiting = 0; clearTimer(replyTimer); state.reply = text; setNote(state, '')
      const say = speakableText(text, CALL_SPEAK_MAX)
      if (!say) continue
      const segs = speechSegments(say)
      stopListening()
      for (const seg of segs) {
        const id = `c${++spoken}`
        outstanding.add(id)
        try { native.speak(id, seg) } catch (err) { outstanding.delete(id); log(`通話念出失敗：${err?.message}`) }
      }
      clearTimer(speakDog)
      speakDog = setTimer(() => { speakDog = null; if (speakingNow()) { outstanding.clear(); try { native.stopSpeak() } catch { /* 已停 */ } speakDone() } }, SPEAK_DOG_BASE_MS + [...say].length * SPEAK_DOG_PER_CHAR_MS)
    }
    refresh()
    if (closing) { maybeFinish(); return }
    if (fresh && !speakingNow()) relistenSoon(RELISTEN_MS)   // 這則沒有可以念的字：直接回到聽你說
  }

  async function start(entries = []) {
    if (state.active) return false
    const why = canStart()
    if (why) { setNote(state, why, true); return false }
    setNote(state, ''); state.heard = ''; state.reply = ''
    const my = ++gen
    Object.assign(state, { active: true, phase: 'starting', muted: false, seconds: 0, level: 0 })
    seen = new Set((entries ?? []).filter(m => m?.k === 'them').map(logKey))
    listening = sending = guard = closing = false; awaiting = 0; sentCalls = 0; silent = errors = busyCount = 0; outstanding.clear()
    voiceWait = DICT_VOICE_STALL_MS
    const fail = async msg => {
      setNote(state, msg, true)
      if (my === gen) await end({ keepNote: true })
      return false
    }
    if (!native || !native.available()) return fail(NO_RECOGNIZER_TEXT)
    unsub = native.onEvent(onEvent)
    if (native.micState() !== 'granted') {
      const ok = await perm.wait()
      if (my !== gen) return false
      if (!ok) return fail(MIC_DENIED_TEXT)
    }
    if (my !== gen) return false
    t0 = now() || 1
    tick = setTick(() => { state.seconds = Math.floor((now() - t0) / 1000) }, 1000)
    refresh()
    listenIfDue()
    return true
  }

  async function end({ keepNote = false } = {}) {
    if (!state.active) return null
    const seconds = t0 ? Math.floor((now() - t0) / 1000) : 0
    gen++
    state.active = false; state.phase = 'idle'; state.level = 0
    if (!keepNote) setNote(state, '')
    if (tick) clearTick(tick)
    for (const t of [relistenTimer, guardTimer, replyTimer, speakDog, stallTimer, voiceTimer]) clearTimer(t)
    perm.answer(false)
    if (unsub) unsub()
    tick = unsub = relistenTimer = guardTimer = replyTimer = speakDog = stallTimer = voiceTimer = null
    listening = sending = guard = closing = false; awaiting = 0; t0 = 0; outstanding.clear()
    try { native?.end() } catch (e) { log(`通話結束時關閉語音失敗：${e?.message}`) }
    return { seconds }
  }

  function toggleMute() {
    if (!state.active) return
    state.muted = !state.muted
    if (state.muted) { stopListening(); state.level = 0 } else listenIfDue()
  }

  return { state, start, end, toggleMute, onLog }
}
