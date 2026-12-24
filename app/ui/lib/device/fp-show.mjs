import { t } from '../i18n/t.mjs'
export const FP_SHOW_WINDOW_MS = 5 * 60_000

export const FP_SHOW_TEXT = {
  get pcTitle() { return t('fp_show.title') },
  get pcHeading() { return t('fp_show.heading') },
  get pcBody() { return t('fp_show.body') },
  pcFp: fp => t('fp_show.fingerprint', { fp }),
  pcCountdown: ms => { const s = Math.max(0, Math.ceil((Number(ms) || 0) / 1000)); return t('fp_show.countdown', { minutes: Math.floor(s / 60), seconds: s % 60 }) },
  get pcCancel() { return t('fp_show.cancel') },
  get pcQrFailed() { return t('fp_show.qr_failed') },
  get pcQrAlt() { return t('fp_show.qr_alt') },
}

export const groupFp16 = fp => (/^[0-9a-f]{16}$/.test(String(fp ?? '')) ? String(fp).match(/.{4}/g).join(' ') : '')

export function applyFpShow(fps, p) {
  if (typeof p?.id === 'string') { fps.id = p.id; fps.busy = false }
  if (Number.isFinite(p?.until)) fps.until = p.until
}
