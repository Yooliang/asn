// 帳號設定：換帳號後自動選繼續（#2725）。電腦版與手機版「進階設定 → Claude」共用的字（#2923）；按鍵在 Rust 那邊（src-tauri/src/launch/auto_continue.rs），
// 後台規則見 supabase/migrations/20261207210000_other_account_auto.sql（預設開）。
export const OTHER_ACCOUNT_AUTO_LABEL = '換帳號後自動選繼續'
export const OTHER_ACCOUNT_AUTO_NOTE = 'Claude Code 停下來說這段對話屬於另一個帳號時，ASN 替你選繼續。目前只對 Windows 電腦上由 ASN 開的 Claude 夥伴有作用。Claude Code 會記住這個選擇；之後關掉這裡，也不會再問那兩個帳號。'

export function otherAccountAutoState(ref, api, errorText) {
  const on = ref(null), busy = ref(false), msg = ref('')
  const load = async () => {
    try { on.value = await api.getOtherAccountAuto(); msg.value = '' } catch (e) { on.value = null; msg.value = errorText(e) }
  }
  const toggle = async want => {
    if (busy.value || on.value === null) return
    busy.value = true; msg.value = ''
    try { on.value = await api.setOtherAccountAuto(want) } catch (e) { msg.value = errorText(e) } finally { busy.value = false }
  }
  return { on, busy, msg, load, toggle }
}
