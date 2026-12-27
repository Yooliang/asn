import { checkName } from '../onboard/onboard.mjs'

export const PROFILE_ERR_CLEAR_MS = 5000

export const profileAccountText = acct => (acct?.signed_in === true ? `已登入：${acct.email || '（沒有 email）'}` : '尚未登入')

export function profileFieldsState(ref, api, errorText, { accountName, setAccountName, later = setTimeout }) {
  const nameDraft = ref(''), nameErr = ref(''), nameBusy = ref(false), nameUnsaved = ref(false)
  let again = false
  const flash = text => { nameErr.value = text; later(() => { if (nameErr.value === text) nameErr.value = '' }, PROFILE_ERR_CLEAR_MS) }
  const saveOnce = async () => {
    nameUnsaved.value = false
    const sent = nameDraft.value, c = checkName(sent)
    if (!c.ok) { nameDraft.value = accountName(); flash(c.error); return }
    nameErr.value = ''
    const typed = c.name
    const tidy = () => { if (nameDraft.value === sent) nameDraft.value = typed }
    if (typed === accountName()) { tidy(); return }
    try { setAccountName(await api.setAccountName(typed)); tidy() }
    catch (e) { nameErr.value = errorText(e); nameUnsaved.value = true }
  }
  const commitName = async () => {
    if (nameBusy.value) { again = true; return }
    nameBusy.value = true
    try { do { again = false; await saveOnce() } while (again) } finally { nameBusy.value = false }
  }
  return { nameDraft, nameErr, nameBusy, nameUnsaved, commitName }
}
