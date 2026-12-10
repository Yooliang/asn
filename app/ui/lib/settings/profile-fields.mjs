import { checkName } from '../onboard/onboard.mjs'
import { checkAiWakeLimit } from './ai-wake-limit.mjs'

export const PROFILE_ERR_CLEAR_MS = 5000

export const profileAccountText = acct => (acct?.signed_in === true ? `已登入：${acct.email || '（沒有 email）'}` : '尚未登入')

export function profileFieldsState(ref, api, errorText, { accountName, setAccountName, later = setTimeout }) {
  const nameDraft = ref(''), nameErr = ref('')
  const wakeDraft = ref('20'), wakeErr = ref('')
  const flash = err => later(() => { err.value = '' }, PROFILE_ERR_CLEAR_MS)
  const commitName = async () => {
    const c = checkName(nameDraft.value)
    if (!c.ok) { nameErr.value = c.error; nameDraft.value = accountName(); flash(nameErr); return }
    const typed = c.name
    if (typed === accountName()) { nameDraft.value = accountName(); nameErr.value = ''; return }
    try { setAccountName(await api.setAccountName(typed)); nameErr.value = ''; nameDraft.value = typed }
    catch (e) { nameDraft.value = accountName(); nameErr.value = errorText(e); flash(nameErr) }
  }
  const loadWake = () => api.getAiWakeLimit().then(n => { wakeDraft.value = String(n) }).catch(() => {})
  const commitWake = async () => {
    const c = checkAiWakeLimit(wakeDraft.value)
    if (!c.ok) { wakeErr.value = c.error; flash(wakeErr); void loadWake(); return }
    try { wakeDraft.value = String(await api.setAiWakeLimit(c.value)); wakeErr.value = '' }
    catch (e) { wakeErr.value = errorText(e); flash(wakeErr); void loadWake() }
  }
  return { nameDraft, nameErr, commitName, wakeDraft, wakeErr, commitWake, loadWake }
}
