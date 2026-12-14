// 舊的內建通道夥伴（缺固定編號、載入時被略過）的狀態與動作（#2479、#2702）：清單由橋讀出（bridgeApi.status 的 keyless），
// 畫面放在「通知」分頁的一則通知（lib/notice/notice-local.mjs），不再是名單上方的橫幅。
import { plainChineseError } from '../notice/plain-errors.mjs'
// removable＝記在名冊裡、可以整批移除的；config＝寫在設定檔裡、可以由 ASN 補好編號的。
// 只有電腦版的橋在讀這些，所以只有電腦的 list.html 有。這個檔在 node 也要能載入（測試）。

/** 按了移除之後，最多等橋做完幾次（每次間隔一秒；橋幾秒檢查一次）；超過就照橋回的狀態顯示，之後的定時讀取接手 */
const REMOVE_POLLS = 30
const STEP_MS = 1000
const FILL_FAIL_TEXT = '沒有補成功，請稍後再試'
/** 補好編號後，最多等名單上出現補好的那幾位多久（毫秒）；逾時算「沒能放回名單」 */
export const FILL_WAIT_MS = 35_000
const FILL_POLL_MS = 1000
/** 後端回「編號補好了、但沒能載入」的句首（畫面靠它認出這一種）；與 Rust 端 FILL_NOT_LISTED 同字 */
export const FILL_NOT_LISTED_HEAD = '已補齊設定，但這次沒能放回名單'
export const FILL_NOT_LISTED = `${FILL_NOT_LISTED_HEAD}，請重新開啟 ASN。`

// 補編號失敗的白話原因：後端回的失敗字串原樣顯示（它已經是白話）；不是中文字串（例如指令不存在）就換成固定句，原文進 log。邏輯與改名共用 plain-errors 那一份
const fillFailText = e => plainChineseError(e, FILL_FAIL_TEXT, 200)

/** 名單裡「這台電腦上、已有夥伴編號」的夥伴名字：補好的人要靠編號認，不拿名字去比別台電腦的同名好友，也不算還沒有編號的 */
export const listedHere = (friends, selfNode) => (Array.isArray(friends) ? friends : []).filter(f => f && f.node === selfNode && f.partnerId).map(f => String(f.agent ?? ''))
const fillCount = r => (Array.isArray(r) ? r.length : Number.isFinite(Number(r)) ? Number(r) : 0)

/** 狀態與觸發。status：() => Promise<橋狀態>；remove：() => Promise<橋狀態>；fill：() => Promise<補了幾位>；delay 測試可換 */
export function createKeylessWatch({ status, remove, fill = async () => { throw new Error('這個版本還不能補好設定，請更新到最新版再試') }, roster = () => [], reactive = x => x, delay = ms => new Promise(r => setTimeout(r, ms)), log = (...a) => console.info(...a) }) {
  const st = reactive({ removable: [], config: [], sameName: [], stuck: null, removing: false, filling: false, failed: false, loaded: false })
  let asking = false   // 這個畫面送出的移除還沒追完：定時讀取先不蓋掉按鈕狀態
  const apply = s => {
    st.loaded = s?.keyless_checked === true
    st.removable = s?.keyless?.removable ?? []
    st.config = s?.keyless?.config ?? []
    st.sameName = s?.keyless?.same_name ?? []
    st.removing = s?.keyless_removing === true
    st.failed = !st.removing && s?.keyless_remove_fail === true
    if (st.stuck && allListed(st.stuck.names)) st.stuck = null   // 之後它們真的回到名單了：那一行自己消失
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
  const allListed = names => { const here = new Set(roster().map(String)); return names.every(n => here.has(n)) }
  // 補好編號並重新載入，三種結果：
  //  (a) { ok: true, count }：補好的那幾位真的出現在名單上才算（輪詢名單，最多 FILL_WAIT_MS）
  //  (b) { ok: false, partial: true, text }：編號補好了、但沒能放回名單（後端說載入失敗，或等到逾時）：通知留著，換成這句白話
  //  (c) { ok: false, text }：補編號本身失敗，設定維持原樣
  async function doFill() {
    if (st.removing || st.filling) return { ok: false, text: '還有一件事在做，請稍後再試' }
    st.filling = true
    const names = [...new Set(st.config)]
    const partial = async why => {
      log('[ASN] 補好編號但沒放回名單', why)
      st.stuck = { names, text: FILL_NOT_LISTED }
      await refresh()
      return { ok: false, partial: true, text: FILL_NOT_LISTED }
    }
    try {
      let count
      try { count = fillCount(await fill()) } catch (e) {
        const raw = String(e?.message ?? e ?? '')
        log('[ASN] 補好編號失敗', raw)
        const text = fillFailText(e)
        return text.startsWith(FILL_NOT_LISTED_HEAD) ? await partial(raw) : { ok: false, text }
      }
      await refresh()
      if (count > 0) {
        let waited = 0
        while (!allListed(names) && waited < FILL_WAIT_MS) { await delay(FILL_POLL_MS); waited += FILL_POLL_MS }
        if (!allListed(names)) return await partial('等了 ' + FILL_WAIT_MS / 1000 + ' 秒名單上還沒出現')
      }
      st.stuck = null
      return { ok: true, count }
    } finally {
      st.filling = false
    }
  }
  return { st, refresh, remove: doRemove, fill: doFill }
}
