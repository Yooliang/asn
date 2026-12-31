import { t } from '../i18n/t.mjs'
import { STATE, STATE_TEXT, SHORT_TEXT } from '../device/device-state.mjs'

export const TOOL_STATUS_TEXT = Object.freeze({
  recheck: '重新檢查',
  rechecking: '正在檢查…',
  latest: '已是最新版',
  behind: v => `有新版 ${v}`,
  latestUnknown: '暫時查不到',
  loginUnknown: '登入狀態查不到',
  checking: '檢查中…',
  detectUnknown: '暫時查不到，請按「重新檢查」。',
})

export const notInstalledText = (hint, checking) => hint || (checking ? TOOL_STATUS_TEXT.checking : TOOL_STATUS_TEXT.detectUnknown)

const loggedInText = n => (n > 1 ? `${SHORT_TEXT[STATE.LOGGED_IN]} ${n} 家` : SHORT_TEXT[STATE.LOGGED_IN])

export function toolStatusView(status, loading = false) {
  if (!status) {
    const w = loading ? { kind: 'wait', text: TOOL_STATUS_TEXT.checking } : null
    return {
      latest: w ?? { kind: 'unknown', text: TOOL_STATUS_TEXT.latestUnknown },
      login: w ?? { kind: 'unknown', text: TOOL_STATUS_TEXT.loginUnknown },
    }
  }
  const latest = status.version_state === 'latest' ? { kind: 'ok', text: TOOL_STATUS_TEXT.latest }
    : status.version_state === 'behind' && status.latest ? { kind: 'behind', text: TOOL_STATUS_TEXT.behind(status.latest) }
    : { kind: 'unknown', text: TOOL_STATUS_TEXT.latestUnknown }
  const login = status.login === 'in' ? { kind: 'in', text: loggedInText(Number(status.login_count) || 0) }
    : status.login === 'out' ? { kind: 'out', text: STATE_TEXT[STATE.LOGGED_OUT] }
    : status.login === 'not_needed' ? { kind: 'unknown', text: t('launch.login_not_needed') }
    : { kind: 'unknown', text: TOOL_STATUS_TEXT.loginUnknown }
  return { latest, login }
}
