import { WEB_IDLE_TEXT } from '../device/web-idle-text.mjs'

export const SECURITY_KEY = 'security'

export const SECURITY_SCOPE_TEXT = Object.freeze({ local: '僅限這台電腦', account: '全帳號' })

export const SECURITY_TEXT = Object.freeze({
  title: '安全性',
  summary: '別的設備能對這台做什麼',
  phoneNote: '其他項目請到電腦 ASN 的設定裡改。',
  photoHead: '傳照片',
  photoLocation: '傳圖時保留位置',
  photoLocationNote: '打開後，你傳出的照片會保留拍攝地點，收到的人和 AI 都看得出照片在哪裡拍的。關掉時照片照樣傳出，只是先拿掉拍攝地點。改一次，你所有的設備都照這個做。有些手機選照片時就會先拿掉拍攝地點，這種照片打開了也不會有。',
  launchHead: '開新夥伴',
  remoteLaunchNote: '打開後，你自己的其他設備（手機、別台電腦）可以替你的電腦開新夥伴、看畫面。改一次，同一個帳號、已更新到新版 ASN 的電腦都照這個做。',
  limitsHead: '開新夥伴的資料夾與次數',
  webIdleHead: WEB_IDLE_TEXT.title,
  viewHead: '遠端查看與操作',
  switchHead: '切換帳號',
  loginHead: '手機替這台登入',
  noPhones: '還沒有連過這台的手機；手機連過之後會出現在這裡。',
  remoteControl: '遠端控制（Remote Control，/rc）',
  remoteControlNote: '只管這台之後新開或重開的 Claude 夥伴：打開後，它們會出現在 claude.ai/code 的最近項目，可以在 claude.ai 遠端接手；換過 Claude 帳號後同一位夥伴可能重複出現；已開著的視窗不受影響。',
  permPhone: '權限框傳到其他設備',
  permPhoneNote: '夥伴停著等你選的時候，你的手機和其他電腦開著 ASN 會跳出同一個框，可以直接在那裡回答。框的內容和選項會經過 ASN 的伺服器、只傳給你登入的設備，回答或過期後就清掉；裡面可能有指令、路徑、帳號信箱或計畫內容。關掉就只在這台電腦上問你。',
  allowSwitch: '允許別台設備替這台切換帳號',
  allowSwitchNote: '開了之後，手機或別台設備可以替這台切換 Claude 帳號。',
})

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
