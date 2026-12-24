import { t } from '../i18n/t.mjs'
import { friendlyPhotoError, SEND_FAILED_TEXT } from './photo.mjs'
import { inlineBox } from './photo-inline.mjs'

export const PEND_TEXT = Object.freeze({
  get wait() { return t('pending_attach.wait') },
  get busy() { return t('pending_attach.busy') },
  failTitle: SEND_FAILED_TEXT,
  get retry() { return t('pending_attach.retry') },
  get remove() { return t('pending_attach.remove') },
})

export const PEND_ACTS = Object.freeze([
  Object.freeze({ key: 'retry', get label() { return PEND_TEXT.retry } }),
  Object.freeze({ key: 'remove', get label() { return PEND_TEXT.remove } }),
])

export const SENT_HOLD_MS = 1500
export const SENT_POLL_MS = 60

export const pendKind = source => {
  if (source?.kind === 'file' || source?.kind === 'image') return source.kind
  return /^image\//.test(String(source?.type ?? '')) ? 'image' : 'file'
}

export const pendBox = (e, { phone = false } = {}) => inlineBox({ width: e.width, height: e.height }, { phone })

export const pendFailText = err => friendlyPhotoError(err?.message ?? err)

export function makePreviewUrl(source, kind) {
  if (kind !== 'image' || typeof URL?.createObjectURL !== 'function') return ''
  try { return URL.createObjectURL(source) } catch (e) {
    console.info('[ASN] 暫存列的預覽圖做不出來，改畫檔案卡', String(e?.message ?? e))
    return ''
  }
}

export function releasePreviewUrl(url) {
  if (!url || typeof URL?.revokeObjectURL !== 'function') return
  URL.revokeObjectURL(url)
}
