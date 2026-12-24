import { plainMessage } from '../notice/plain-errors.mjs'

export const SETTINGS_NOT_SAVED = '設定沒有存起來，重新打開 ASN 會回到原本的樣子'
export const CHATS_NOT_SAVED = '最近的對話沒有存在這台設備上，重新打開 ASN 時要從後台重新讀'

export function createSaveNotice({ text, show }) {
  let failing = false
  return {
    ok() { failing = false },
    fail(e) {
      if (failing) return
      failing = true
      show(e ? `${text}：${plainMessage(e)}` : `${text}。`)
    },
  }
}

export const watchSave = (notice, saving) => saving.then(done => { if (done === false) notice.fail(null); else notice.ok() }, e => { console.warn('[ASN] 沒存成', String(e?.message ?? e)); notice.fail(e) })
