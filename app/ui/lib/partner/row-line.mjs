import { SUB_LAPSED_TEXT, rosterLookup, rosterQuota, subLapsedOf } from '../account/account-roster.mjs'
import { displayVendorKey, engineKey, engineLabel } from '../roster/tabs.mjs'
import { usageAccountOf } from '../usage/usage-account.mjs'
import { t } from '../i18n/t.mjs'
import { partnerLine } from './partner-line.mjs'
import { SERVICE_ENGINE } from './partner-vendor.mjs'

export const needsAccounts = v => v === 'quota' || v === 'account'

export const ROW_LINE_TEXT = Object.freeze({
  get noWords() { return t('row_line.no_words') },
  get noAccount() { return t('row_line.no_account') },
  get noPlace() { return t('row_line.no_place') },
})

const plainRow = (icon, text, faded = false) => ({ icon, text, faded })
const missing = (icon, text) => plainRow(icon, text, true)

function quotaRow(entry, now) {
  if (!entry) return missing('usage', ROW_LINE_TEXT.noAccount)
  if (subLapsedOf(entry)) return plainRow('usage', SUB_LAPSED_TEXT.tag)
  const q = rosterQuota(entry, { now })
  if (q.exhausted) return plainRow('usage', [q.text, q.resetText].filter(Boolean).join('・'), q.stale)
  const tight = q.known ? q.bars.filter(b => !b.expired).reduce((a, b) => (!a || b.pct < a.pct ? b : a), null) : null
  return tight ? plainRow('usage', [t('row_line.left', tight), tight.reset].filter(Boolean).join('・'), q.stale) : missing('usage', q.text)
}

export function rowLineOf(mode, friend, { words = null, now = Date.now(), roster = null, device = '', place = friend?.psm ?? '' } = {}) {
  if (mode === 'words') return partnerLine(friend, words, now) ?? missing('msg', ROW_LINE_TEXT.noWords)
  if (mode === 'place') return plainRow('tabs', [device, place || ROW_LINE_TEXT.noPlace].filter(Boolean).join('・'))
  if (!needsAccounts(mode)) return null
  if (engineKey(friend) === SERVICE_ENGINE) return missing(mode === 'quota' ? 'usage' : 'accounts', t('row_line.service_no_account'))
  const used = usageAccountOf(friend, roster)
  if (mode === 'quota') return quotaRow(used?.email ? rosterLookup(roster)(used.vendor, used.email) : null, now)
  const vendor = engineLabel(displayVendorKey(friend))
  return used?.email ? plainRow('accounts', `${vendor}・${used.email}`) : missing('accounts', `${vendor}・${ROW_LINE_TEXT.noAccount}`)
}
