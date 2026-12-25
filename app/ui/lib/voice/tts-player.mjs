import { BARE_URL } from '../chat/bare-url.mjs'
import { mapFaces } from '../chat/text.mjs'
import { speechSegments } from './speech-split.mjs'

export const SPEAK_MAX = 900

export function speakableText(raw, max = SPEAK_MAX) {
  let s = String(raw ?? '')
  s = s.replace(/```[\s\S]*?```/g, ' ')
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(?:b|i|u|em|strong|code|kbd|sub|sup|p|div|span|details|summary)>/gi, ' ')
  s = s.replace(/(\*\*|__|~~|`)(?=\S)(.{1,400}?)(?<=\S)\1/g, '$2')
  s = s.replace(/!?\[([^\]\n]+)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, '$1').replace(/^[ \t|:-]{3,}$/gm, '')
  s = s.replace(new RegExp(BARE_URL.source, 'gi'), ' ')
  s = mapFaces(s, () => ' ', { ai: true })
  s = s.replace(/(\d\S{0,3}?)[ \t]?[~～][ \t]?(?=[$＄]?\d)/g, '$1到').replace(/(\d)[ \t]?\*[ \t]?(?=\d)/g, '$1乘')
  s = s.replace(/[`*_~#>|]+/g, ' ').replace(/^[^\S\n]*[-+]\s+/gm, '')
  s = s.replace(/([\p{L}\p{N}\p{Pe}%])[^\S\n]*\n\s*(?=\S)/gu, '$1，')
  s = s.replace(/\s+/g, ' ').trim()
  const chars = [...s]
  if (chars.length <= max) return s
  const cut = chars.slice(0, max).join('')
  const at = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('. '), cut.lastIndexOf('\n'))
  return (at > max * 0.5 ? cut.slice(0, at + 1) : cut).trim()
}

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
    catch (e) { return this.#fail(gen, e?.message || '念出訊息失敗。') }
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

/** 瀏覽器版的音檔：base64 → Blob 網址 → Audio；播完或停止就釋放網址 */
export function browserAudio(b64, mime = 'audio/mpeg') {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }))
  const a = new Audio(url)
  let freed = false
  const free = () => { if (!freed) { freed = true; URL.revokeObjectURL(url) } }
  const h = { onended: null, play: () => a.play(), stop() { a.pause(); free() } }
  a.addEventListener('ended', () => { free(); h.onended?.() })
  return h
}
