import { t } from '../i18n/t.mjs'
import { SECURITY_SCOPE_TEXT } from './security.mjs'

export const ADVANCED_KEY = 'advanced'

export const ADVANCED_VENDORS = Object.freeze([
  { key: 'claude', title: 'Claude', get sub() { return t('advanced.claude_sub') } },
  { key: 'codex', title: 'Codex', get sub() { return t('advanced.cli_sub') } },
  { key: 'gemini', title: 'Gemini', get sub() { return t('advanced.cli_sub') } },
  { key: 'grok', title: 'Grok', get sub() { return t('advanced.cli_sub') } },
  { key: 'pi', title: 'pi', get sub() { return t('advanced.pi_sub') } },
].map(v => Object.freeze(v)))

export const advancedTools = (tools, vendor) => (Array.isArray(tools) ? tools : []).filter(tool => tool?.id === vendor)

export const ADVANCED_TEXT = Object.freeze({
  get title() { return t('advanced.title') },
  get summary() { return t('advanced.summary') },
  get phoneTools() { return t('advanced.phone_tools') },
  get handoff() { return t('advanced.handoff') },
  get scopeLocal() { return SECURITY_SCOPE_TEXT.local },
  get scopeAccount() { return t('advanced.scope_account') },
  get accountHead() { return t('advanced.account_head') },
  get unread() { return t('advanced.unread') },
  get piUnread() { return t('advanced.pi_unread') },
  get phoneOthers() { return t('advanced.phone_others') },
  get phonePiTitle() { return t('advanced.pi_sub') },
  get phonePi() { return t('advanced.phone_pi') },
})

const CLI_NAMES = Object.freeze({ claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', grok: 'Grok', pi: 'pi' })
export const advancedCliName = vendor => (CLI_NAMES[vendor]
  ? t('advanced.cli_name', { name: CLI_NAMES[vendor] })
  : t('advanced.cli'))
export const advancedToolHead = vendor => t('advanced.cli_head', { tool: advancedCliName(vendor) })
export const advancedVendor = vendor => ADVANCED_VENDORS.find(v => v.key === vendor) ?? null
export const advancedKey = vendor => (advancedVendor(vendor) ? `${ADVANCED_KEY}:${vendor}` : ADVANCED_KEY)
export const advancedVendorOf = key => ADVANCED_VENDORS.find(v => key === `${ADVANCED_KEY}:${v.key}`)?.key ?? ''
