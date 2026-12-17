import { normalizePage } from './mobile-fourth.mjs'
import { mobileSettingTitle } from './mobile-settings.mjs'
import { GUIDE_ENTRY_LABEL, phoneGuide } from './mobile-guides.mjs'
import { acctPageTitle } from './mobile-acct.mjs'

const LAUNCH_TITLE = '開新夥伴'
export function pageTitle(raw) {
  const p = normalizePage(raw)
  if (!p) return ''
  if (p.kind === 'acct') return acctPageTitle('devices')
  if (p.kind === 'launch') return LAUNCH_TITLE
  if (p.kind === 'setting') return mobileSettingTitle(p.cat)
  return p.guide ? (phoneGuide(p.guide)?.guide.title ?? GUIDE_ENTRY_LABEL) : GUIDE_ENTRY_LABEL
}
