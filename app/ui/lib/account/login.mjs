import { t } from '../i18n/t.mjs'

export const PROVIDERS = [
  { key: 'google', label: '用 Google 登入', name: 'Google' },
  { key: 'github', label: '用 GitHub 登入', name: 'GitHub' },
]
export const providerKeys = () => PROVIDERS.map(p => p.key)

export const PHASES = ['idle', 'waiting', 'setting', 'error', 'restart', 'other']

export function phaseText(phase, provider = '', device = '') {
  const name = PROVIDERS.find(p => p.key === provider)?.name ?? ''
  const phone = device === 'phone'
  switch (phase) {
    case 'waiting': return `請在瀏覽器完成${name ? ` ${name} ` : ''}登入，完成後回到這裡。${phone ? '（瀏覽器登入完會自動回到 ASN；沒有回來的話，請自己切回來。）' : ''}`
    case 'setting': return `登入完成，正在設定${phone ? '這支手機' : '這台電腦'}…`
    default: return ''
  }
}

// 登入後綁定的結果 → 登入畫面下一步（#2204）：
// 綁定成功但自動重新啟動失敗（restart_failed 有字）＝停在「請自己重新開啟」，不能進名單（新金鑰還沒載入，重試也只會回 bound 不重啟）
export function bindNext(out) {
  const text = typeof out?.restart_failed === 'string' ? out.restart_failed.trim() : ''
  if (text) return { action: 'restart-needed', text }
  if (out?.state === 'created') return { action: 'wait' }
  if (out?.state === 'other_account') return { action: 'choose' }
  return { action: 'enter' }
}

// Rust 端回來的錯誤字串 → 畫面用的話（已經是中文就原樣，空的給預設）
export function errorText(e) {
  const s = String(e?.message ?? e ?? '').trim()
  return s || '登入沒有完成，請再試一次'
}

const DEVICE_NAME = {
  browser: () => t('device.this_browser'),
  computer: () => t('device.this_computer'),
  phone: () => t('device.this_phone'),
}
const TAKE_CONFIRM = {
  browser: () => t('login.other_confirm_browser'),
  computer: () => t('login.other_confirm_computer'),
  phone: () => t('login.other_confirm_phone'),
}
export const deviceName = device => DEVICE_NAME[device]()
export const otherAccountText = device => ({
  get title() { return t('login.other_title', { device: deviceName(device) }) },
  get sub() { return t('login.other_sub', { device: deviceName(device) }) },
  get back() { return t('login.other_back') },
  get take() { return t('login.other_take', { device: deviceName(device) }) },
  get confirm() { return TAKE_CONFIRM[device]() },
  get yes() { return t('login.other_yes') },
  get no() { return t('login.other_no') },
})

export const canStart = phase => phase === 'idle' || phase === 'error'

export const PENDING_HINT = '這台電腦尚未綁到你的帳號（認領後會自動完成）'

export function accountView(status, info) {
  if (!status?.signed_in) {
    return { signedIn: false, title: '尚未登入', detail: '登入後，這台電腦會自動連到你的帳號，換電腦時也能用同一個帳號。', mine: false }
  }
  const email = status.email || '（沒有 email）'
  let detail = ''
  let mine = false
  if (info) {
    mine = info.this_node_mine === true
    const n = Number.isInteger(info.node_count) ? info.node_count : 0
    detail = mine ? `這台電腦已連到你的帳號，帳號底下共有 ${n} 台電腦。` : PENDING_HINT
  }
  return { signedIn: true, title: `已登入：${email}`, detail, mine }
}

// 沒有節點金鑰＝新電腦：登入後要建立節點；有金鑰的舊電腦登入後改為自動綁定
export const needsDeviceSetup = (hasNode, status) => !hasNode && status?.signed_in === true

// 登入畫面是否顯示「暫時不登入」小字連結：只有這台已有節點金鑰、而且沒在登入途中
export const showSkip = (canSkip, phase) => canSkip === true && (phase === 'idle' || phase === 'error')
export const SKIP_LABEL = '暫時不登入（只用這台電腦的金鑰）'

// 這台電腦已經有節點金鑰（舊電腦、或登入掉了）：沒登入時收發信照常，登入畫面要講清楚，免得以為停擺
export const STILL_RUNNING_NOTE = '這台電腦還在收發信，夥伴照常工作；登入後才能在這裡打字和管理。'
// 名單視窗上方的提醒條：沒登入時（登入掉了、或選了暫時不登入），切換帳號會暫停
export const RELOGIN_BAR_TEXT = '這台電腦還沒登入，收發信照常。'
export const RELOGIN_BAR_HINT = '收發信和夥伴照常工作，但切換帳號暫停。請重新登入。'
export const RELOGIN_BAR_ACTION = '登入'
export const RELOGIN_BAR_DISMISS = '知道了'
export const LOGIN_NOT_SAVED_TEXT = '這次登入沒能保存，下次開啟需要重新登入'
export const LOGIN_NOT_SAVED_ACTION = '重新登入'
export const showReloginBar = (hasNode, signedIn, dismissed) => hasNode === true && signedIn === false && dismissed !== true
export const LOGOUT_NOTE = '登出後，這台電腦還會繼續收發信、回報帳號，夥伴照常工作；只是不能在這裡打字和管理，切換帳號也會暫停。'
export const LOGOUT_PHONE_NOTE = '登出後會回到登入畫面，這支手機不再收到通知，重新登入才能看訊息和回信。電腦上的夥伴照常工作。'
export const LOGOUT_WEB_NOTE = '登出後會回到登入畫面，這個瀏覽器不再收到新訊息，重新登入才能看訊息和回信。電腦上的夥伴照常工作。'
export const LOGOUT_ONLY_LABEL = '只登出'
export const LOGOUT_STOP_LABEL = '登出並關閉 ASN'
export const LOGOUT_STOP_NOTE = '選「登出並關閉 ASN」：關閉後這台電腦停止收發信，下次開啟 ASN 才會恢復。'
export const LOGOUT_STOP_AUTOSTART_NOTE = '你設了開機自動啟動，下次開機 ASN 會自己開啟，收發信也就恢復。'
export const LOGOUT_CANCEL_LABEL = '取消'
export const LOGOUT_DONE_TEXT = '已登出，正在回到登入畫面…這台電腦照常收發信。'
export const LOGOUT_STOP_DONE_TEXT = '已登出，ASN 即將關閉，關閉期間這台電腦不收發信；下次開啟 ASN 會恢復。'

export const LAST_USED_LABEL = '上次使用'
export const WEB_LOGIN_SUB = '登入後，這個瀏覽器就能收發信、管理你的夥伴。'
export const WEB_LOGIN_GOING = '正在帶你到登入頁…'
