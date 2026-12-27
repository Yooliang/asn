import { t } from '../i18n/t.mjs'
import { OWN_PROGRAM_VENDORS, ownToolId } from './auto-run.mjs'
import { cliLoginApi } from '../core/tauri.mjs'
import { plainMessage } from '../notice/plain-errors.mjs'

export const OWN_LOGIN_VENDORS = OWN_PROGRAM_VENDORS
const ACCOUNT_ONLY = ['minimax']

export function createOwnLogin({ reactive = o => o, api = cliLoginApi } = {}) {
  const state = reactive({ vendors: OWN_LOGIN_VENDORS, labels: Object.fromEntries(OWN_LOGIN_VENDORS.map(id => [id, ACCOUNT_ONLY.includes(id) ? t('own_login.label_account') : t('own_login.label')])), button: t('own_login.button'), busy: false, id: '', kind: '', text: '' })
  async function open(id) {
    if (state.busy || !OWN_LOGIN_VENDORS.includes(id)) return
    state.busy = true
    Object.assign(state, { id, text: '' })
    try {
      await api.login(ownToolId(id))
      Object.assign(state, { kind: 'ok', text: ACCOUNT_ONLY.includes(id) ? t('own_login.opened_account') : t('own_login.opened') })
    } catch (e) {
      console.info('[ASN] own login window not opened', id, String(e?.message ?? e))
      Object.assign(state, { kind: 'fail', text: t('own_login.failed', { why: plainMessage(e) }) })
    } finally { state.busy = false }
  }
  return { state, open }
}
