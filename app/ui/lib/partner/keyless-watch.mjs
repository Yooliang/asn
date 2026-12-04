// 舊的內建通道夥伴（缺固定編號、載入時被略過）的狀態與動作（#2479、#2702）：清單由橋讀出（bridgeApi.status 的 keyless），
// 畫面放在「通知」分頁的一則通知（lib/notice/local-notices.mjs），不再是名單上方的橫幅。
// removable＝記在名冊裡、可以整批移除的；config＝寫在設定檔裡、可以由 ASN 補好編號的。
// 只有電腦版的橋在讀這些，所以只有電腦的 list.html 有。這個檔在 node 也要能載入（測試）。

/** 按了移除之後，最多等橋做完幾次（每次間隔一秒；橋幾秒檢查一次）；超過就照橋回的狀態顯示，之後的定時讀取接手 */
const REMOVE_POLLS = 30
const STEP_MS = 1000
const FILL_FAIL_TEXT = '沒有補成功，請稍後再試'

// 補編號失敗的白話原因：後端回的失敗字串原樣顯示（它已經是白話）；不是中文字串（例如指令不存在）就換成固定句，原文進 log
export const fillFailText = e => {
  const t = String(e?.message ?? e ?? '').replace(/\s+/g, ' ').trim()
  return /[一-鿿]/.test(t) && t.length <= 200 ? t : FILL_FAIL_TEXT
}
const fillCount = r => (Array.isArray(r) ? r.length : Number.isFinite(Number(r)) ? Number(r) : 0)

/** 狀態與觸發。status：() => Promise<橋狀態>；remove：() => Promise<橋狀態>；fill：() => Promise<補了幾位>；delay 測試可換 */
export function createKeylessWatch({ status, remove, fill = async () => { throw new Error('這個版本還不能補好編號') }, reactive = x => x, delay = ms => new Promise(r => setTimeout(r, ms)), log = (...a) => console.info(...a) }) {
  const st = reactive({ removable: [], config: [], removing: false, filling: false, failed: false, loaded: false })
  let asking = false   // 這個畫面送出的移除還沒追完：定時讀取先不蓋掉按鈕狀態
  const apply = s => {
    st.loaded = !!s   // 讀到過狀態才算數（沒讀到時不能拿「清單是空的」去清掉「關掉」的記錄）
    st.removable = s?.keyless?.removable ?? []
    st.config = s?.keyless?.config ?? []
    st.removing = s?.keyless_removing === true
    st.failed = !st.removing && s?.keyless_remove_fail === true
  }
  // 取不到狀態（舊版後端、橋沒在跑）就不顯示，不吵人
  async function refresh() {
    if (asking) return
    try { apply(await status()) } catch { apply(null) }
  }
  async function doRemove() {
    if (st.removing || st.filling) return false
    asking = true
    st.removing = true
    st.failed = false
    try {
      let s = await remove()
      for (let i = 0; i < REMOVE_POLLS && s?.keyless_removing === true; i++) {
        await delay(STEP_MS)
        s = await status()
      }
      apply(s)
    } catch (e) {
      // 要求沒送到（橋沒在跑等）：清單留著、講沒成功、按鈕恢復；原文寫進 log
      log('[ASN] 移除舊筆沒送出', String(e?.message ?? e))
      st.removing = false
      st.failed = true
    } finally {
      asking = false
    }
    return true
  }
  // 補好編號並重新載入：回 { ok: true, count } 或 { ok: false, text }（白話原因）；補完重讀一次狀態，補好的就從清單消失
  async function doFill() {
    if (st.removing || st.filling) return { ok: false, text: '還有一件事在做，請稍後再試' }
    st.filling = true
    try {
      const count = fillCount(await fill())
      await refresh()
      return { ok: true, count }
    } catch (e) {
      log('[ASN] 補好編號失敗', String(e?.message ?? e ?? ''))
      return { ok: false, text: fillFailText(e) }
    } finally {
      st.filling = false
    }
  }
  return { st, refresh, remove: doRemove, fill: doFill }
}
