import { CATALOG } from '../i18n/catalog.mjs'
import { DEFAULT_LANG } from '../i18n/lang.mjs'
import { isSignedOut, msgOf } from '../notice/plain-errors.mjs'
import { ROOM_LOAD_FAIL_TEXT } from '../mobile/mobile-rooms.mjs'
import { RELOGIN_BAR_TEXT, showReloginBar } from './login.mjs'

export const AUTH_LOST_EVENT = 'auth-signed-out'

export const reloginBarText = device => (device === 'phone' ? RELOGIN_BAR_TEXT.replace('這台電腦', '這支手機') : RELOGIN_BAR_TEXT)

export const ROOMS_NEED_LOGIN_TEXT = '需要重新登入才看得到所有群組。'
export const roomsNoteText = ({ err = false, signed = true } = {}) => (err ? ROOM_LOAD_FAIL_TEXT : signed === false ? ROOMS_NEED_LOGIN_TEXT : '')
export const ROSTER_LOAD_FAIL_TEXT = CATALOG['common.offline_sentence'][DEFAULT_LANG]
export const ROSTER_CONNECTING_TEXT = '正在連上 ASN…'

export const roomsUnsigned = r => r?.signed === false
export const roomsLoginLost = r => r?.signed === false && (r?.reason === 'login_expired' || r?.reason === 'not_signed_in')
export const looksLikeLoginLost = e => isSignedOut(e) || /\b401\b|登入已過期|請重新登入/.test(msgOf(e))

export function createReloginWatch({ status, hub = null, canSkipLogin, reactive = x => x, onSignedIn = () => {} }) {
  const st = reactive({ show: false, notSaved: false, notSavedShow: false, signedIn: false })
  let unsub = null
  let dismissed = false
  let notSavedDismissed = false
  let reloginApplies = false
  let wasSignedIn = null
  // 「登入有問題」：後台回報登入失效、事件、401 時成立。登入檔還在（signed_in 仍是 true）時也要維持，
  // 例行檢查不能把提示收起來；只有真的成功換到憑證（群組列表回 signed:true）或重新登入才解除（#1764 B 審查）
  let troubled = false
  async function refresh({ force = false } = {}) {
    try {
      if (force) troubled = true
      const s = await status()
      st.notSaved = s?.login_not_saved === true
      const nowIn = s?.signed_in === true
      if (nowIn && wasSignedIn === false) troubled = false   // 重新登入了
      if (nowIn && !troubled) dismissed = false
      if (nowIn && wasSignedIn === false) onSignedIn()   // 從未登入變成已登入
      if (s?.signed_in === true || s?.signed_in === false) { wasSignedIn = nowIn; st.signedIn = nowIn }
      const known = s?.signed_in === true ? true : s?.signed_in === false ? false : null
      const hasNode = canSkipLogin() === true
      reloginApplies = showReloginBar(hasNode, troubled ? false : known, false)
      st.show = showReloginBar(hasNode, troubled ? false : known, dismissed)
      syncNotSaved()
    } catch { st.show = false; st.notSaved = false; reloginApplies = false; syncNotSaved() }
    return st.show
  }
  function syncNotSaved() { st.notSavedShow = st.notSaved === true && !reloginApplies && !notSavedDismissed }
  const dismiss = () => { dismissed = true; st.show = false }
  const dismissNotSaved = () => { notSavedDismissed = true; syncNotSaved() }
  // 清掉登入的事件：這是「剛掉」，之前按過「知道了」也要再提醒一次
  const onLost = () => { dismissed = false; return refresh({ force: true }) }
  return {
    st,
    refresh,
    dismiss,
    dismissNotSaved,
    onLost,
    /** 群組列表回來了：登入已失效就立刻再查一次 */
    noteRooms: r => {
      if (roomsLoginLost(r)) return refresh({ force: true })
      if (r?.signed === true && troubled) { troubled = false; return refresh() }   // 成功換到憑證：解除
      return Promise.resolve(st.show)
    },
    /** 任何請求失敗：像登入失效（401…）就立刻再查一次 */
    noteError: e => (looksLikeLoginLost(e) ? refresh({ force: true }) : Promise.resolve(st.show)),
    /** 回到前景（手機不能只在開 App 時查一次） */
    onForeground: () => refresh(),
    /** 掛上事件（重複呼叫先退訂舊的）；收不到事件不影響其他觸發 */
    attach(h) {
      try { unsub?.() } catch { /* 退訂失敗不影響 */ }
      unsub = null
      try { unsub = h?.subscribe(AUTH_LOST_EVENT, () => { void onLost() }) ?? null } catch { /* 沒有事件通道（測試、舊殼） */ }
      return unsub
    },
    /** 第一次查登入狀態；有給 hub 就順便掛上事件 */
    start() {
      if (hub) this.attach(hub)
      return refresh()
    },
  }
}
