// 帳號設定：換帳號後自動選繼續（#2725）。電腦版與手機版「進階設定 → Claude」共用的字（#2923）；按鍵在 Rust 那邊（src-tauri/src/launch/auto_continue.rs），
// 後台規則見 supabase/migrations/20261207210000_other_account_auto.sql（預設開）。
export const OTHER_ACCOUNT_AUTO_LABEL = '換帳號後自動選繼續'
export const OTHER_ACCOUNT_AUTO_NOTE = 'Claude Code 停下來說這段對話屬於另一個帳號時，ASN 替你選繼續。目前只對 Windows 電腦上由 ASN 開的 Claude 夥伴有作用。Claude Code 會記住這個選擇；之後關掉這裡，也不會再問那兩個帳號。'

/**
 * 兩個殼共用的狀態與存檔。`on` 是 null＝讀不到（勾選框變灰，`msg` 說明原因），不拿預設值假裝知道。
 * `ref` 由呼叫端給（這支檔在 node 也要能載入）
 */
export function otherAccountAutoState(ref, api, errorText) {
  const on = ref(null), busy = ref(false), msg = ref('')
  const load = async () => {
    try { on.value = await api.getOtherAccountAuto(); msg.value = '' } catch (e) { on.value = null; msg.value = errorText(e) }
  }
  /** el＝被按的勾選框：先還原成目前的值，存成了才由綁定改它（存不成不能停在看起來存好的樣子） */
  const toggle = async el => {
    const want = el.checked
    el.checked = on.value === true
    if (busy.value || on.value === null) return
    busy.value = true; msg.value = ''
    try { on.value = await api.setOtherAccountAuto(want) } catch (e) { msg.value = errorText(e) } finally { busy.value = false }
  }
  return { on, busy, msg, load, toggle }
}
