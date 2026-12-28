import { PLACEHOLDER_NAMES } from '../mobile/mobile.mjs'
import { patchWithFallback } from '../settings/settings-save.mjs'
import { visibleName } from '../partner/partner-name.mjs'

export const ONBOARD_STORE = 'onboard'
export const NAME_MAX = 40
export const STEP_ACCOUNT = 'account'
export const STEP_DEVICE = 'device'

export const TEXT = {
  title: '歡迎使用 ASN',
  accountHead: '你的名字',
  accountHint: '帳號的名字，所有設備共用，對方看到的就是它。例如「小明」。',
  deviceHead: '這台設備的名稱',
  deviceHint: '所有設備看到的都是這個名字，例如「手機」「家用機」。預設帶這台的名稱，可以直接改，之後在設備頁也能改。',
  next: '下一步',
  done: '完成',
  saving: '儲存中…',
  retry: '再試一次',
  settingsNote: '之後可以在設定裡修改。',
  skip: '先跳過，之後在設定裡取名字',
}

export function hasAccountName(name) {
  const n = String(name ?? '').trim()
  return n !== '' && !PLACEHOLDER_NAMES.includes(n)
}

export function onboardSteps({ done, accountName, deviceCustom, device = true }) {
  if (done === true) return []
  const steps = []
  if (!hasAccountName(accountName)) steps.push(STEP_ACCOUNT)
  if (device !== false && deviceCustom !== true) steps.push(STEP_DEVICE)
  return steps
}

export function checkName(raw) {
  const name = visibleName(String(raw ?? ''))
  if (!name) return { ok: false, name, error: '名字不能是空的' }
  if ([...name].length > NAME_MAX) return { ok: false, name, error: `名字最多 ${NAME_MAX} 個字` }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return { ok: false, name, error: '名字不能含控制字元' }
  return { ok: true, name, error: '' }
}

export const stepLabel = (steps, step) => (steps.length > 1 ? `第 ${steps.indexOf(step) + 1} 步，共 ${steps.length} 步` : '')

export async function planOnboarding({ store, status, accountInfo, startup, device = true }) {
  const st = await status().catch(() => null)
  if (st?.signed_in !== true) return { steps: [], accountName: '' }
  const saved = (await store.load().catch(() => null)) ?? {}
  if (saved.done === true) return { steps: [], accountName: '' }
  let info = null
  try { info = await accountInfo() } catch { return { steps: [], accountName: '', unknown: true } }
  const accountName = typeof info?.owner_name === 'string' ? info.owner_name : ''
  const steps = onboardSteps({ done: false, accountName, deviceCustom: startup.window_name_custom === true, device })
  if (steps.length === 0) await patchWithFallback(store, { done: true }, { ...saved, done: true }).catch(() => {})
  return { steps, accountName }
}

export const markOnboarded = async store => {
  const saved = (await store.load().catch(() => null)) ?? {}
  if (!(await patchWithFallback(store, { done: true }, { ...saved, done: true }))) throw new Error('設定檔暫時讀不到，這次沒有存，請稍後再試')
}

export function onboardFinish({ ref, save, leave, errorText }) {
  const failed = ref(''), saving = ref(false)
  const finish = async () => {
    if (saving.value) return
    saving.value = true
    try { await save(); leave() } catch (e) { failed.value = errorText(e) } finally { saving.value = false }
  }
  return { failed, saving, finish }
}
