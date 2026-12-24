import { t } from '../i18n/t.mjs'
import { checkName } from '../onboard/onboard.mjs'

export const PROFILE_ERR_CLEAR_MS = 5000

export const profileAccountText = acct => (acct?.signed_in === true ? t('profile_fields.signed_in', { account: acct.email || t('profile_fields.no_email') }) : t('launch_way.signed_out'))

export function profileFieldsState(ref, api, errorText, { accountName, setAccountName, later = setTimeout }) {
  const nameDraft = ref(''), nameErr = ref('')
  const flash = err => later(() => { err.value = '' }, PROFILE_ERR_CLEAR_MS)
  const commitName = async () => {
    const c = checkName(nameDraft.value)
    if (!c.ok) { nameErr.value = c.error; nameDraft.value = accountName(); flash(nameErr); return }
    const typed = c.name
    if (typed === accountName()) { nameDraft.value = accountName(); nameErr.value = ''; return }
    try { setAccountName(await api.setAccountName(typed)); nameErr.value = ''; nameDraft.value = typed }
    catch (e) { nameDraft.value = accountName(); nameErr.value = errorText(e); flash(nameErr) }
  }
  return { nameDraft, nameErr, commitName }
}
