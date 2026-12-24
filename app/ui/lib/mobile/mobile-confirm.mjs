import { t } from '../i18n/t.mjs'
import { shellConfirm } from '../../shells/android-confirm.mjs'
export const noLockText = () => t('remote_view.no_lock')
export const CONFIRM_TIMEOUT_MS = 120_000

export async function confirmViewer(win = globalThis, timeoutMs = CONFIRM_TIMEOUT_MS) {
  return shellConfirm(win, timeoutMs, 'confirmViewer')
}

export async function confirmWithToken(challenge, win = globalThis, timeoutMs = CONFIRM_TIMEOUT_MS) {
  if (!/^[0-9a-f]{64}$/.test(String(challenge ?? ''))) return 'cancel'
  return shellConfirm(win, timeoutMs, 'confirmWithToken', String(challenge))
}
