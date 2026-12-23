import { friendlyPhotoError, SEND_FAILED_TEXT } from './photo.mjs'
import { inlineBox } from './photo-inline.mjs'

export const PEND_TEXT = Object.freeze({
  wait: '等待中',
  busy: '傳送中…',
  failTitle: SEND_FAILED_TEXT,
  retry: '重送',
  remove: '刪除',
})

export const PEND_ACTS = Object.freeze([
  Object.freeze({ key: 'retry', label: PEND_TEXT.retry }),
  Object.freeze({ key: 'remove', label: PEND_TEXT.remove }),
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
