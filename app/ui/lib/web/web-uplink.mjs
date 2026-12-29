import { createUplink as createLinkUplink, resendRule } from '../link/link-line.mjs'
import { RETRY_KEY_OF, RETRY_SAFE_ACTIONS } from './action-retry.mjs'

export { incoming, LINK_TOKEN_ACTION, outgoing, UPLINK_MAX_BYTES } from '../link/link-line.mjs'

export const canResend = resendRule({ safe: RETRY_SAFE_ACTIONS, keyed: RETRY_KEY_OF })

export const createUplink = ({ find, log }) => createLinkUplink({ find, canResend, log })
