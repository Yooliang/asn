import { t } from '../i18n/t.mjs'
import { WEB_IDLE_TEXT } from '../device/web-idle-text.mjs'

export const SECURITY_KEY = 'security'

export const SECURITY_SCOPE_TEXT = Object.freeze({ local: '僅限這台電腦', account: '全帳號' })

export const SECURITY_TEXT = Object.freeze({
  title: '安全性',
  summary: '別的設備能對你的電腦做什麼',
  get phoneNote() { return t('settings.security_phone_note') },
  get webNote() { return t('settings.security_web_note') },
  get phoneSync() { return t('settings.security_phone_sync') },
  get photoHead() { return t('settings.security_photo_head') },
  get photoLocation() { return t('settings.security_photo_location') },
  get photoLocationNote() { return t('settings.security_photo_location_note') },
  get photoPhoneOff() { return t('settings.security_photo_location_phone_off') },
  get photoPhoneOn() { return t('settings.security_photo_location_phone_on') },
  get photoPhoneAllow() { return t('settings.security_photo_location_phone_allow') },
  get photoPhoneSettings() { return t('settings.security_photo_location_phone_settings') },
  launchHead: '開新夥伴',
  get remoteLaunchPhone() { return t('settings.security_remote_launch_phone') },
  get remoteLaunchNote() { return t('settings.security_remote_launch_note') },
  get remoteLaunchNotePhone() { return t('settings.security_remote_launch_note_phone', { note: SECURITY_TEXT.remoteLaunchNote }) },
  get limitsHead() { return t('settings.security_limits_head') },
  get readingHead() { return t('settings.security_reading_head') },
  get screenReading() { return t('settings.security_screen_reading') },
  get screenReadingNote() { return t('settings.security_screen_reading_note') },
  webIdleHead: WEB_IDLE_TEXT.title,
  viewHead: '遠端查看與操作',
  switchHead: '切換帳號',
  loginHead: '手機替這台登入',
  noPhones: '還沒有連過這台的手機；手機連過之後會出現在這裡。',
  get mobileView() { return t('settings.security_mobile_view') },
  get mobileViewNotePhone() { return t('settings.security_mobile_view_note_phone') },
  remoteControl: '遠端控制（Remote Control，/rc）',
  get remoteControlNotePhone() { return t('settings.security_remote_control_note_phone') },
  remoteControlNote: '只管你的電腦之後新開或重開的 Claude 夥伴：打開後，它們會出現在 claude.ai/code 的最近項目，可以在 claude.ai 遠端接手；換過 Claude 帳號後同一位夥伴可能重複出現；已開著的視窗不受影響。',
  permPhone: '權限框傳到其他設備',
  get permPhoneNotePhone() { return t('settings.security_perm_phone_note_phone') },
  permPhoneNote: '夥伴停著等你選的時候，你的手機和其他電腦開著 ASN 會跳出同一個框，可以直接在那裡回答。框的內容和選項會經過 ASN 的伺服器、只傳給你登入的設備，回答或過期後就清掉；裡面可能有指令、路徑、帳號信箱或計畫內容。關掉就只在電腦上問你。',
  get allowSwitch() { return t('settings.security_allow_switch_phone') },
  get allowSwitchPhone() { return t('settings.security_allow_switch_phone') },
  get allowSwitchNotePhone() { return t('settings.security_allow_switch_note_phone') },
  allowSwitchNote: '開了之後，手機或別台設備可以替你的電腦切換 Claude 帳號。',
})

const phoneRow = (key, label, help) => Object.freeze({ key, get label() { return SECURITY_TEXT[label] }, get help() { return SECURITY_TEXT[help] } })
const phoneSection = (head, ...rows) => Object.freeze({ head, rows: Object.freeze(rows) })
export const SECURITY_PHONE_SECTIONS = Object.freeze([
  phoneSection(SECURITY_TEXT.launchHead, phoneRow('remote_launch', 'remoteLaunchPhone', 'remoteLaunchNotePhone')),
  phoneSection(SECURITY_TEXT.viewHead,
    phoneRow('mobile_view', 'mobileView', 'mobileViewNotePhone'),
    phoneRow('perm_phone', 'permPhone', 'permPhoneNotePhone'),
    phoneRow('remote_control', 'remoteControl', 'remoteControlNotePhone')),
  phoneSection(SECURITY_TEXT.switchHead, phoneRow('allow_switch', 'allowSwitchPhone', 'allowSwitchNotePhone')),
])

export const SCREEN_READING_ROW = phoneRow('screen_reading', 'screenReading', 'screenReadingNote')

export const SECURITY_ITEMS = Object.freeze([
  { key: 'remoteLaunch', ops: ['bridge-launch'], scope: 'account' },
  { key: 'mobileView', ops: ['bridge-mobile-view'], scope: 'account' },
  { key: 'remoteControl', ops: ['launch-remote-control'], scope: 'account' },
  { key: 'permPhone', ops: ['bridge-perm-phone'], scope: 'account' },
  { key: 'allowSwitch', ops: ['acct-allow-switch'], scope: 'account' },
  { key: 'loginOk', ops: ['known-login-ok'], scope: 'local' },
  { key: 'launchLimits', ops: ['launch-cwd-add', 'launch-cwd-remove', 'launch-cwd-suggest', 'launch-max'], scope: 'local' },
  { key: 'photoLocation', ops: ['app.photo-location'], scope: 'account' },
  { key: 'webIdle', ops: ['app.web-idle'], scope: 'account' },
  { key: 'screenReading', ops: ['app.screen-reading'], scope: 'account' },
].map(i => Object.freeze({ ...i, ops: Object.freeze([...i.ops]) })))

export const securityScope = op => SECURITY_SCOPE_TEXT[SECURITY_ITEMS.find(i => i.ops.includes(op))?.scope] ?? ''

export const securityAside = ops => {
  const scopes = [...new Set(ops.map(securityScope))]
  return scopes.length === 1 ? scopes[0] : ''
}

export const loginOkShown = (dev, known) => Boolean(dev && known) && (dev.phone === true || known.loginOk === true)

export const trustedPhones = (devs, byNode) => (Array.isArray(devs) ? devs : [])
  .filter(d => d && !d.self && loginOkShown(d, byNode?.[d.key]))
  .map(d => ({ dev: d, known: byNode[d.key] }))
