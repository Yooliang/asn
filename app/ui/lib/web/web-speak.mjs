import { SPEAK_FAIL_TEXT } from '../voice/tts-player.mjs'
import { hasCjk, msgOf } from '../notice/plain-errors.mjs'

export const SPEAK_TEXT_MAX = 1000
export const SPEAK_WAIT_MS = 80_000
export const SPEAK_FAIL = Object.freeze({
  413: `一次最多念 ${SPEAK_TEXT_MAX} 字。`,
  502: '語音合成暫時失敗，請稍後再試。',
  503: '維護者還沒有在後台啟用念出訊息。',
})

const speakBody = ({ text, voice }) => {
  const clean = String(text ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, ' ').trim()
  if (!clean) throw new Error('沒有可以念的文字')
  if ([...clean].length > SPEAK_TEXT_MAX) throw new Error(`一次最多念 ${SPEAK_TEXT_MAX} 字`)
  return { text: clean, ...(typeof voice === 'string' && voice ? { voice } : {}) }
}

export async function speakBytes(backend, args) {
  const body = speakBody(args)
  try { return await backend.bytes('tts', { body, timeoutMs: SPEAK_WAIT_MS }) } catch (e) {
    if (e?.code || hasCjk(msgOf(e))) throw e
    throw new Error(SPEAK_FAIL[e?.status] ?? SPEAK_FAIL_TEXT)
  }
}
