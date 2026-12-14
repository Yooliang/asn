// 手機版的語音輸入（純輸入法）：按一下開始聽，邊講邊把字放進輸入框，安靜多久都繼續聽、由使用者自己停，不自動送出。
// 聽用的是通話同一套外殼（CallVoice.kt 的 SpeechRecognizer，zh-TW，含名字偏向）；權限沿用 RECORD_AUDIO，沒有就先詢問。
// 不限對象（AI 夥伴與人都能用）。不碰瀏覽器、不碰 Tauri，也完全不認識「寄信」：沒有 send 可呼叫，結果只會交給 onText（放進輸入框）。
// 外殼同一時間只有一個事件接收者，所以語音輸入與通話互斥（畫面上通話中不給按、語音輸入中不給通話）。
//   native：與 mobile-call.mjs 相同的外殼橋 { available(), micState(), requestMic(), listen(namesJson), stopListen(), end(), onEvent(fn) → 取消訂閱 }
// 階段（phase）：idle｜starting 等權限｜listening 聆聽中
import { namesJsonOf, normalize } from '../voice/stt-text.mjs'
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
  language: '這支手機的語音辨識不支援中文（台灣）。',
  other: '語音辨識出了問題，請再試一次。',
}
export const DICT_BACKGROUND = '語音輸入已停止（螢幕關閉或切到其他程式）。'
export const DICT_PERM_TIMEOUT_MS = 120_000
export const DICT_STALL_MS = 60_000
export const DICT_LEVELS = 31

/** 這支手機能不能語音輸入（有外殼、也有語音辨識服務）。不能就不顯示按鈕 */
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

const PUNCT_END = /[，。、！？；：,.!?;:…~～]$/
const PUNCT_START = /^[，。、！？；：,.!?;:…]/
export const DICT_PERIOD_MIN = 6

export function joinSegments(done, piece) {
  const cur = String(done ?? ''), add = String(piece ?? '').trim()
  if (/[,.!?;:]$/.test(cur) && /^[A-Za-z0-9]/.test(add)) return `${cur} ${add}`
  const plain = !cur || !add || PUNCT_END.test(cur) || PUNCT_START.test(add) || (/[A-Za-z0-9]$/.test(cur) && /^[A-Za-z0-9]/.test(add))
  return plain ? appendDictation(cur, add) : `${cur}，${add}`
}

export function closeSentence(text) {
  const s = String(text ?? '')
  const spoken = [...s.replace(/[\s\p{P}]/gu, '')]
  if (spoken.length < DICT_PERIOD_MIN || PUNCT_END.test(s) || !/[㐀-鿿]/.test(s)) return s
  return `${s}。`
}

export function createMobileDictation({
  native, onText, hints = () => [], reactive = x => x,
  setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id), log = () => {},
}) {
  const state = reactive({ phase: 'idle', note: '', noteFail: false, heard: '', done: '', levels: [], interrupted: false })
  let unsub = null, guardTimer = null, againTimer = null, listening = false, gen = 0, shown = '', busy = 0
  const perm = createMicPermission({ native, setTimer, clearTimer, timeoutMs: DICT_PERM_TIMEOUT_MS })   // 等使用者回答麥克風權限（跟通話共用）

  function finish() {   // 收尾：放掉外殼的辨識器、取消訂閱、回到 idle
    gen++
    clearTimer(guardTimer); guardTimer = null
    clearTimer(againTimer); againTimer = null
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
    const piece = normalize(raw) || normalize(state.heard)
    state.heard = ''
    state.done = joinSegments(state.done, piece)
    return piece
  }

  function wrapUp() {
    settle('')
    state.done = closeSentence(state.done)
    show()
  }

  const arm = () => { clearTimer(guardTimer); guardTimer = setTimer(() => { guardTimer = null; stalled() }, DICT_STALL_MS) }

  function stalled() {
    try { native.stopListen() } catch (e) { log(`語音輸入重新開始聽失敗：${e?.message}`) }
    settle('')
    show()
    arm()
    again(RELISTEN_MS)
  }

  function hear() {
    listening = true
    try { native.listen(namesJsonOf(hints), true); return true } catch (e) { log(`語音輸入開始聽失敗：${e?.message}`); end(DICT_NOTES.other); return false }
  }

  function again(ms) {
    listening = false
    clearTimer(againTimer)
    againTimer = setTimer(() => { againTimer = null; hear() }, ms)
  }

  function onResult(raw) {
    const piece = settle(raw)
    if (!show()) return end('')
    if (piece) busy = 0
    arm()
    again(RELISTEN_MS)
  }

  function onSegment(raw) {
    const piece = settle(raw)
    if (!show()) return end('')
    if (piece) busy = 0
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

  const hearLevel = v => { state.levels = [...state.levels, Math.max(0, Math.min(1, Number(v) || 0))].slice(-DICT_LEVELS) }

  function onEvent(e) {
    if (!e || typeof e !== 'object') return
    switch (e.t) {
      case 'perm': perm.answer(e.granted === true); return
      case 'level': if (listening) hearLevel(e.v); return
      case 'partial':
        if (!listening || !e.text) return
        state.heard = String(e.text); arm()
        if (!show()) end('')
        return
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
