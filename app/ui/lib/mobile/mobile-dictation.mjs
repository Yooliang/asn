import { namesJsonOf, normalize } from '../voice/stt-text.mjs'
import { phoneSttLangTag } from '../voice/voice-prefs.mjs'
import { createMicPermission } from '../voice/mic-permission.mjs'
import { setNote } from '../voice/voice-note.mjs'
import { BUSY_RELISTEN_MS, RELISTEN_MS } from './mobile-call.mjs'

export const DICT_BUSY_TRIES = 5

export const DICT_TIP = { idle: '語音輸入：用說的打字，講完再選送出或編輯', starting: '準備中…按一下取消', listening: '聆聽中…按一下結束' }
export const DICT_DENIED = '沒有麥克風權限，不能語音輸入。請到手機的「設定」→「應用程式」→「ASN」→「權限」，允許使用麥克風。'
export const DICT_NOTES = {
  busy:'語音辨識服務忙碌中，請稍後再試。',
  denied: DICT_DENIED,
  network: '語音辨識連不上網路，請稍後再試。',
  language: '這支手機的語音辨識不支援所選的語言，請在設定 → 提醒與聲音換一個語言。',
  other: '語音辨識出了問題，請再試一次。',
}
export const DICT_BACKGROUND = '語音輸入已停止（螢幕關閉或切到其他程式）。'
export const DICT_PERM_TIMEOUT_MS = 120_000
export const DICT_STALL_MS = 60_000
export const DICT_LEVELS = 31
export const DICT_VOICE_STALL_MS = 6_000
export const DICT_VOICE_STALL_MAX_MS = 24_000
export const DICT_VOICE_LEVEL = 0.35
export const DICT_VOICE_MIN = 10
export const DICT_HINT_MS = 1_500
export const DICT_LISTEN_MODE = 'segmented'
export const DICT_ECHO_MIN = 6

export function canDictate(native) {
  try { return !!native && native.available() === true } catch { return false }
}

/** 辨識出的字接在輸入框現有文字後面：空的直接放；前後都是英數字才補一個空格（中文之間不加） */
export function appendDictation(draft, text) {
  const add = String(text ?? '').trim()
  const cur = String(draft ?? '')
  if (!add) return cur
  if (!cur) return add
  const need = /[A-Za-z0-9]$/.test(cur) && /^[A-Za-z0-9]/.test(add)
  return cur + (need ? ' ' : '') + add
}

const bare = s => normalize(s).replace(/[\s\p{P}]/gu, '')

export function finalText(raw, heard, done = '') {
  const got = normalize(raw), had = normalize(heard)
  const g = bare(got), h = bare(had)
  const said = h.endsWith(g) && bare(done).endsWith(h.slice(0, h.length - g.length))
  return !g || (h.length > g.length && h.includes(g) && !said) ? had : got
}
const PUNCT_END = /[，。、！？；：,.!?;:…~～]$/
const PUNCT_START = /^[，。、！？；：,.!?;:…]/
export const DICT_PERIOD_MIN = 6
const ASK_END = /(?:[嗎吗]|是不是|[對对]不[對对]|好不好|行不行|[會会]不[會会]|能不能|可不可以|要不要|有[沒没]有|怎[麼么][辦办])$/
const ASK_WORD = /什[麼么]|怎[麼么]|怎[樣样]|哪|[誰谁]|[幾几]|多少|多久|如何|[為为]何/
const ASK_ABOUT = /不知道|不[曉晓]得|不[確确]定|想知道|想[問问]|看看|[確确][認认]|告[訴诉]我|不管|[無无][論论]/
export function isAsking(text) {
  const last = String(text ?? '').split(/[，。！？；,.!?;]/).pop()
  if (/[嗎吗]$/.test(last)) return true
  if (ASK_ABOUT.test(last)) return false
  return ASK_END.test(last) || (/呢$/.test(last) && ASK_WORD.test(last))
}

export function joinSegments(done, piece) {
  const cur = String(done ?? ''), add = String(piece ?? '').trim()
  if (/[,.!?;:]$/.test(cur) && /^[A-Za-z0-9]/.test(add)) return `${cur} ${add}`
  const plain = !cur || !add || PUNCT_END.test(cur) || PUNCT_START.test(add) || (/[A-Za-z0-9]$/.test(cur) && /^[A-Za-z0-9]/.test(add))
  return plain ? appendDictation(cur, add) : `${cur}${isAsking(cur) ? '？' : '，'}${add}`
}

export function closeSentence(text) {
  const s = String(text ?? '')
  const spoken = [...s.replace(/[\s\p{P}]/gu, '')]
  if (spoken.length < DICT_PERIOD_MIN || PUNCT_END.test(s) || !/[㐀-鿿]/.test(s)) return s
  return `${s}${isAsking(s) ? '？' : '。'}`
}

export function createMobileDictation({
  native, onText, hints = () => [], lang = () => 'zh', reactive = x => x,
  setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id), log = () => {},
}) {
  const state = reactive({ phase: 'idle', note: '', noteFail: false, heard: '', done: '', levels: [], interrupted: false, reconnecting: false })
  let unsub = null, guardTimer = null, againTimer = null, listening = false, gen = 0, shown = '', busy = 0
  let voiceTimer = null, hintTimer = null, voiceWait = DICT_VOICE_STALL_MS, voiced = 0, cut = ''
  const perm = createMicPermission({ native, setTimer, clearTimer, timeoutMs: DICT_PERM_TIMEOUT_MS })

  function finish() {
    gen++
    clearTimer(guardTimer); guardTimer = null
    clearTimer(againTimer); againTimer = null
    clearTimer(voiceTimer); voiceTimer = null
    clearTimer(hintTimer); hintTimer = null
    voiceWait = DICT_VOICE_STALL_MS; voiced = 0; cut = ''; state.reconnecting = false
    perm.answer(false)
    if (unsub) unsub()
    unsub = null; listening = false
    state.phase = 'idle'; state.heard = ''; state.done = ''; state.levels = []
    shown = ''; busy = 0
    try { native?.end() } catch { /* 已停 */ }
  }

  function end(note, fail = false) { finish(); setNote(state, note, fail) }

  function show() {
    const text = joinSegments(state.done, normalize(state.heard))
    if (text === shown) return true
    shown = text
    try { return onText?.(text) !== false } catch (e) { log(`語音輸入放入輸入框失敗：${e?.message}`); return true }
  }

  function settle(raw) {
    const piece = finalText(raw, state.heard, state.done)
    state.heard = ''
    state.done = joinSegments(state.done, piece)
    return piece
  }

  function wrapUp() {
    settle('')
    state.done = closeSentence(state.done)
    show()
  }

  const arm = () => { clearTimer(guardTimer); guardTimer = setTimer(() => { guardTimer = null; restart() }, DICT_STALL_MS) }

  const armVoice = () => { clearTimer(voiceTimer); voiced = 0; voiceTimer = setTimer(() => { voiceTimer = null; voiceCheck() }, voiceWait) }

  const fresh = () => { voiceWait = DICT_VOICE_STALL_MS; armVoice() }

  function restart() {
    try { native.stopListen() } catch (e) { log(`語音輸入重新開始聽失敗：${e?.message}`) }
    const piece = settle('')
    if (bare(piece).length >= DICT_ECHO_MIN) cut = bare(piece)
    show()
    arm()
    again(RELISTEN_MS)
  }

  function voiceCheck() {
    if (!listening || voiced < DICT_VOICE_MIN) return armVoice()
    restart()
    voiceWait = Math.min(voiceWait * 2, DICT_VOICE_STALL_MAX_MS)
    armVoice()
    state.reconnecting = true
    clearTimer(hintTimer)
    hintTimer = setTimer(() => { hintTimer = null; state.reconnecting = false }, DICT_HINT_MS)
  }

  function unecho(raw) {
    const got = bare(raw)
    if (!got) return raw
    if (got === cut) return ''
    cut = ''
    return raw
  }

  function hear() {
    listening = true
    try { native.listen(namesJsonOf(hints), DICT_LISTEN_MODE === 'segmented', phoneSttLangTag(lang())); return true } catch (e) { log(`語音輸入開始聽失敗：${e?.message}`); end(DICT_NOTES.other); return false }
  }

  function again(ms) {
    listening = false
    clearTimer(againTimer)
    againTimer = setTimer(() => { againTimer = null; hear() }, ms)
  }

  function onResult(raw) {
    const piece = settle(unecho(raw))
    if (!show()) return end('')
    if (piece) { busy = 0; fresh() }
    arm()
    again(RELISTEN_MS)
  }

  function onSegment(raw) {
    const piece = settle(unecho(raw))
    if (!show()) return end('')
    if (piece) { busy = 0; fresh() }
    arm()
  }

  function onSessionEnd() {
    settle('')
    show()
    arm()
    again(RELISTEN_MS)
  }

  function onError(raw) {
    settle('')
    show()
    if (raw === 'silence') { arm(); return again(RELISTEN_MS) }
    const kind = DICT_NOTES[raw] ? raw : 'other'
    if (kind === 'busy' && ++busy <= DICT_BUSY_TRIES) return again(BUSY_RELISTEN_MS)
    end(DICT_NOTES[kind], kind === 'denied' || kind === 'language')
  }

  const hearLevel = v => {
    const level = Math.max(0, Math.min(1, Number(v) || 0))
    if (level >= DICT_VOICE_LEVEL) voiced++
    state.levels = [...state.levels, level].slice(-DICT_LEVELS)
  }

  function onEvent(e) {
    if (!e || typeof e !== 'object') return
    switch (e.t) {
      case 'perm': perm.answer(e.granted === true); return
      case 'level': if (listening) hearLevel(e.v); return
      case 'partial': {
        if (!listening || !e.text) return
        const text = unecho(String(e.text))
        if (!text) return
        if (text !== state.heard) fresh()
        state.heard = text; arm()
        if (!show()) end('')
        return
      }
      case 'result': if (listening) onResult(e.text); return
      case 'segment': if (listening) onSegment(e.text); return
      case 'session-end': if (listening) onSessionEnd(); return
      case 'error': if (listening) onError(e.kind); return
      case 'background': if (state.phase !== 'idle') { wrapUp(); state.interrupted = true; end(DICT_BACKGROUND) } return
      default:
    }
  }

  async function start() {
    if (state.phase !== 'idle') return false
    setNote(state, ''); state.heard = ''; state.interrupted = false
    if (!canDictate(native)) { setNote(state, '這支手機沒有內建的語音辨識服務，不能語音輸入。', true); return false }
    const my = ++gen
    state.phase = 'starting'
    unsub = native.onEvent(onEvent)
    if (native.micState() !== 'granted') {
      const ok = await perm.wait()
      if (my !== gen) return false
      if (!ok) { finish(); setNote(state, DICT_DENIED, true); return false }
    }
    if (my !== gen) return false
    state.phase = 'listening'
    arm()
    fresh()
    return hear()
  }

  function cancel() {
    if (state.phase === 'idle') return
    try { native.stopListen() } catch { /* 已停 */ }
    end('')
  }

  function stop() {
    if (state.phase === 'listening') wrapUp()
    cancel()
  }

  const toggle = () => (state.phase === 'idle' ? start() : (stop(), Promise.resolve(false)))
  return { state, start, stop, cancel, toggle }
}
