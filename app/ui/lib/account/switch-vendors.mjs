import { codexManageOn, minimaxAccountsOn } from '../core/flags.mjs'
import { t } from '../i18n/t.mjs'

const NAME = Object.freeze({ claude: 'Claude', codex: 'Codex', grok: 'Grok', minimax: 'MiniMax' })
const OPEN = Object.freeze({ codex: codexManageOn, minimax: minimaxAccountsOn })

export const switchVendorOf = vendor => (Object.hasOwn(NAME, vendor ?? '') ? vendor : 'claude')
export const switchVendorName = vendor => NAME[switchVendorOf(vendor)]
export const switchableVendors = () => Object.keys(NAME).filter(v => !Object.hasOwn(OPEN, v) || OPEN[v]())
export const canSwitchVendor = vendor => switchableVendors().includes(vendor)
export function rowSwitchOf({ vendor, email, node, label } = {}) {
  if (!email || !node) return null
  if (!canSwitchVendor(vendor)) { console.error(`row-switch: vendor not switchable: ${vendor}`); return null }
  return { vendor, email: String(email), node: String(node), label: String(label ?? '') }
}
export const reopensAfterSwitch = vendor => switchVendorOf(vendor) !== 'claude'
export const switchNotice = vendor => (reopensAfterSwitch(vendor) ? t('acct.switched_reopen', { name: switchVendorName(vendor) }) : t('acct.switched_live'))
