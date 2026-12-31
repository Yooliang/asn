import { splitCallEnd } from './call-end.mjs'
import { splitQuote } from '../chat/reply-quote.mjs'
import { choicePlain } from '../partner/ask-choice.mjs'
import { speakableText } from '../voice/tts-player.mjs'

export const REPLY_CODE_NOTE = '對方傳來程式碼，掛斷後在對話裡看。'
export const REPLY_FILE_NOTE = '對方傳來照片或檔案，掛斷後在對話裡看。'

export function callReply(m, max) {
  const cut = splitCallEnd(m?.text)
  const text = choicePlain(splitQuote(cut.text).body.trim() || cut.text.trim())
  const shown = speakableText(text)
  return { ends: cut.ends, shown, say: speakableText(text, max), note: shown ? '' : text ? REPLY_CODE_NOTE : m?.photos?.length ? REPLY_FILE_NOTE : '' }
}
