import { createLinkUplink, resendRule } from '../link/link-line.mjs'
import { RETRY_KEY_OF, RETRY_SAFE_ACTIONS, RETRY_UNLESS } from './action-retry.mjs'

export { incoming, LINK_TOKEN_ACTION, outgoing, UPLINK_MAX_BYTES } from '../link/link-line.mjs'

export const canResend = resendRule({ safe: RETRY_SAFE_ACTIONS, unless: RETRY_UNLESS, keyed: RETRY_KEY_OF })

export const createUplink = ({ find, log }) => createLinkUplink({
  find, canResend,
  onUnsure: ({ action, code, answered }) => log('[ASN]', answered ? `網頁後台 ${action} 走常駐連線沒有結果：${code}` : `網頁後台 ${action} 走常駐連線沒有回應：${code}`),
})
