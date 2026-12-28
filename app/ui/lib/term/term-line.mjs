import { createKeyChain } from './term-keys.mjs'

export const ENTER_DELAY_MS = 120

/** 貼上的文字有幾行；一行以內不用問 */
export function pasteLines(text) {
  const s = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  return s ? s.split('\n').length : 0
}

/** 輸入框送來的字先去掉控制字元：只留一般文字、Tab 與換行（ESC、Ctrl+C 之類不會被當成按鍵打進終端） */
export function stripControls(text) {
  return String(text ?? '').replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '')
}

export function createLineSender({ send, askPaste, emit, ready = () => true, ended = () => false, restart = () => {}, chain = createKeyChain(seq => send(seq, false)) }) {
  let queued = null, lineAsk = false, waiting = [], round = 0
  const handBack = () => { const left = waiting.map(w => w.text).join('\n'); waiting = []; if (left) emit('unsent', left) }
  const typeLine = (text, multi) => {
    const line = { text }
    waiting.push(line)
    void chain.group(async () => {
      if (!waiting.includes(line)) return true
      waiting = waiting.filter(w => w !== line)
      const now = round
      if (!await send(text, multi)) { emit('unsent', text); return false }
      if (now === round) await new Promise(done => setTimeout(done, ENTER_DELAY_MS))
      if (now !== round) return false
      if (await send('\r', false)) return true
      if (now === round) handBack()
      return false
    })
  }
  const flush = () => {
    if (queued === null || !ready()) return
    const t = queued; queued = null
    if (pasteLines(t) > 1) { yieldAsk(); lineAsk = true; askPaste.value = t } else typeLine(t, false)
  }
  const sendLine = text => {
    const t = stripControls(String(text ?? '').replace(/\r\n?/g, '\n')).replace(/\n+$/, '')
    if (!t) return
    if (queued !== null) emit('unsent', queued)
    queued = t
    if (ended()) restart(); else flush()
  }
  // 輸入框那句還在等確認時又貼上別段：那句交還給輸入框，不要被這次蓋掉
  const yieldAsk = () => {
    if (lineAsk) { lineAsk = false; const t = askPaste.value; askPaste.value = null; if (t) emit('unsent', t) }
  }
  const answer = yes => {
    if (!lineAsk) return false
    lineAsk = false
    const t = askPaste.value; askPaste.value = null
    if (yes) typeLine(t, true); else if (t) emit('unsent', t)
    return true
  }
  const takeLeft = () => {
    const left = [...waiting.map(w => w.text), lineAsk ? askPaste.value : null, queued].filter(Boolean).join('\n')
    queued = null; lineAsk = false; waiting = []; round++
    chain.cancel()
    return left || null
  }
  return { sendLine, flush, yieldAsk, answer, takeLeft }
}
