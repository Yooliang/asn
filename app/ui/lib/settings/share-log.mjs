import { logReportApi } from '../core/tauri.mjs'
import { androidBridge } from '../../shells/android-bridge.mjs'
import { toBase64 } from '../voice/wav.mjs'
import { SHARE_LOG_TEXT } from '../update/about-info.mjs'

export const SHARE_LOG_RANGE = '24h'

export const shareLogName = now => `asn-log-${now.toISOString().slice(0, 10)}.txt`

export async function shareUiLog({ api = logReportApi, bridge = androidBridge(globalThis), now = new Date(), log = (...a) => console.info(...a) } = {}) {
  if (typeof bridge?.shareFile !== 'function') { log('[ASN] share log: this shell cannot share files'); return SHARE_LOG_TEXT.failed }
  let text = ''
  try { text = String((await api.preview(SHARE_LOG_RANGE))?.text ?? '') } catch (e) { log('[ASN] share log: log unreadable', String(e?.message ?? e)); return SHARE_LOG_TEXT.failed }
  if (!text.trim()) return SHARE_LOG_TEXT.empty
  const out = bridge.shareFile(shareLogName(now), 'text/plain', toBase64(new TextEncoder().encode(text)))
  if (out?.ok === true) return ''
  log('[ASN] share log: share sheet failed', out?.error ?? 'no reply')
  return SHARE_LOG_TEXT.failed
}
