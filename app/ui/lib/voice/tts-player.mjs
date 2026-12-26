import { BARE_URL } from '../chat/bare-url.mjs'
import { mapFaces } from '../chat/text.mjs'
import { speechSegments } from './speech-split.mjs'

export const SPEAK_MAX = 900
const BEFORE_NUMBER = '(?:第[ \\t]?|上午|下午|早上|中午|晚上|傍晚|凌晨|清晨|[vV]|(?:NT|US|HK)?[$＄]|[¥€£-])'
const UNIT = '(?:\\S{0,2}?[^\\s喔啊呀吧呢哦囉啦唷耶嘛嗎])??'
const NUMBER_RANGE = new RegExp(`(\\d(?:[ \\t]${UNIT}|${UNIT}))(?:[ \\t][~～][ \\t]|[~～])(?=${BEFORE_NUMBER}?\\d)`, 'g')
const WEEKDAY_RANGE = /((?:週|星期|禮拜)[一二三四五六日天])[~～](?=(?:週|星期|禮拜)[一二三四五六日天])/g

export function speakableText(raw, max = SPEAK_MAX) {
  let s = String(raw ?? '')
  s = s.replace(/```[\s\S]*?```/g, ' ')
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(?:b|i|u|em|strong|code|kbd|sub|sup|p|div|span|details|summary)>/gi, ' ')
  s = s.replace(/(\d\*\*(?=\d))|(\*\*|__|~~|`)(?=\S)(.{0,399}?\S)\2/g, (_, power, mark, inner) => power ?? inner)
  s = s.replace(/!?\[([^\]\n]{1,400})\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1').replace(/^[ \t|:-]{3,}$/gm, '')
  s = s.replace(new RegExp(BARE_URL.source, 'gi'), ' ')
  s = mapFaces(s, () => ' ', { ai: true })
  s = s.replace(NUMBER_RANGE, '$1到').replace(WEEKDAY_RANGE, '$1到').replace(/(\d)[ \t]?\*[ \t]?(?=\d)/g, '$1乘')
  s = s.replace(/[`*_~#>|]+/g, ' ').replace(/^[^\S\n]*[-+]\s+/gm, '')
  s = s.replace(/([\p{L}\p{N}\p{S}\p{Pe}\p{Pf}%％\uFE0F])[^\S\n]*\n\s*(?=\S)/gu, '$1，')
  s = s.replace(/\s+/g, ' ').trim()
  const chars = [...s]
  if (chars.length <= max) return s
  const cut = chars.slice(0, max).join('')
  const at = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('. '), cut.lastIndexOf('\n'))
  return (at > max * 0.5 ? cut.slice(0, at + 1) : cut).trim()
}

export const SPEAK_FAIL_TEXT = '念出訊息失敗。'

export class TtsPlayer {
  constructor({ fetchAudio, createAudio, onChange = () => {} }) {
    Object.assign(this, { fetchAudio, createAudio, onChange })
    this.key = ''          // 正在處理（取音檔或播放）的是哪一則
    this.phase = 'idle'    // idle | loading | playing
    this.error = ''
    this.audio = null
    this.queue = []
    this.gen = 0
  }

  #set(key, phase, error = '') { this.key = key; this.phase = phase; this.error = error; this.onChange(this) }

  /** 按鈕：同一則正在處理就停止，否則（停掉別的）播這一則 */
  async toggle(key, text) {
    if (this.phase !== 'idle' && this.key === key) { this.stop(); return }
    this.queue = []
    await this.play(key, text)
  }

  /** opts.stream＝真：切成句子分段合成，第一段好了就先念，念的同時預先合成下一段（通話用） */
  async play(key, raw, opts = {}) {
    this.#halt()
    const text = speakableText(raw, opts.max)
    if (!text) { this.#set('', 'idle', '這則訊息沒有可以念的文字。'); return false }
    const segs = opts.stream ? speechSegments(text) : [text]
    const gen = ++this.gen
    this.#set(key, 'loading')
    return this.#playSeg(key, segs, 0, gen, null)
  }

  async #playSeg(key, segs, i, gen, pre) {
    let res
    try { res = await (pre ?? this.fetchAudio(segs[i])) }
    catch (e) { return this.#fail(gen, e?.message || SPEAK_FAIL_TEXT) }
    if (gen !== this.gen) return false
    const nextP = i + 1 < segs.length ? this.fetchAudio(segs[i + 1]) : null
    nextP?.catch(() => {})
    let audio
    try { audio = this.createAudio(res.audio, res.mime) } catch { return this.#fail(gen, '無法播放聲音。') }
    this.audio = audio
    audio.onended = () => {
      if (gen !== this.gen) return
      if (nextP) { this.#halt(); void this.#playSeg(key, segs, i + 1, gen, nextP) }
      else this.#finish()
    }
    try { await audio.play() } catch { return this.#fail(gen, '無法播放聲音。') }
    if (gen === this.gen) this.#set(key, 'playing')
    return true
  }

  enqueue(key, text, opts = {}) {
    this.queue.push({ key, text, opts })
    if (this.phase === 'idle') { this.#next(); return }
    while (this.queue.length > 3) this.queue.shift()
  }

  stop() { this.queue = []; this.#halt(); this.gen++; this.#set('', 'idle') }

  #halt() { const a = this.audio; this.audio = null; if (a) { a.onended = null; try { a.stop() } catch { /* 已停 */ } } }

  #finish() {
    this.#halt()
    this.#set('', 'idle')
    this.#next()
  }

  #fail(gen, error) {
    if (gen !== this.gen) return false
    this.#halt()
    this.#set('', 'idle', error)
    this.#next()
    return false
  }

  #next() {
    let next
    while ((next = this.queue.shift())) if (speakableText(next.text, next.opts.max)) { void this.play(next.key, next.text, next.opts); return }
  }
}

const SILENT_WAV = 'UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=='
const blobUrl = (b64, mime) => URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: mime }))
let primed = null
let priming = false

export async function primeAudio() {
  if (primed || priming) return
  priming = true
  const a = new Audio(), url = blobUrl(SILENT_WAV, 'audio/wav')
  a.src = url
  try { await a.play(); primed = a } catch (e) { console.info('[ASN] 瀏覽器還不讓網頁出聲', e?.name ?? 'Error') } finally { priming = false; URL.revokeObjectURL(url) }
}

export function browserAudio(b64, mime = 'audio/mpeg') {
  const url = blobUrl(b64, mime)
  const a = primed ?? new Audio()
  a.src = url
  let freed = false
  const free = () => { if (!freed) { freed = true; URL.revokeObjectURL(url) } }
  const h = { onended: null, play: () => a.play(), stop() { if (a.src === url) a.pause(); free() } }
  a.onended = () => { free(); h.onended?.() }
  return h
}
