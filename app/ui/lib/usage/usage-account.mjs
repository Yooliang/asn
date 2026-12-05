// 用量列上的帳號信箱（#2708）：走帳號頁同一份名冊（account-roster.mjs 的 rosterAccountsOn），
// 查「這位夥伴所在那台電腦現在使用中的 Claude 帳號」（本機與遠端視窗一樣；擁有者 12-05 裁定，不另生讀取）。
//   - 不是 Claude 的夥伴（Codex、Gemini 等，用量列走「無用量資料」）：同一份名冊也有它們的帳號，用同一規則查該廠商（夥伴的引擎名）在這台使用中的帳號，
//     恰好一個才給信箱，否則「帳號不明」。Gemini 的名冊沒有「使用中」資訊（後台 nodes 一律空），所以實際上會是「帳號不明」；沒有自訂設定資料夾旗標這回事，不看旗標
//   - 已知用了自訂設定資料夾（friend.usage.customConfig === true，本機橋回報；舊的 friend.customConfig 作後備）：它用的是另一份登入，「帳號不明」
//   - 其餘（旗標 false，或遠端／本機沒掃到而缺旗標）：該台使用中的帳號「恰好一個」才給信箱；
//     沒有、兩個以上、名冊讀不到、舊後台沒有節點資料 → 「帳號不明」，不猜
//   - 殘留風險：用自訂設定資料夾開、而且 ASN 看不到的視窗（遠端視窗、Windows 上視窗自己的環境），會顯示該台使用中的帳號，可能不是它實際用的；
//     旗標隨用量列上傳的跟進單 Yooliang/asn#2716 會讓遠端也標得出來
// 回 { vendor, email } 或 { vendor, email: '', unknown: true } 或 null。純函式，不碰網路。
import { rosterAccountsOn } from '../account/account-roster.mjs'

const UNKNOWN = { vendor: 'claude', email: '', unknown: true }
const engineOf = f => String(f?.engine || 'claude').toLowerCase()
// 自訂設定資料夾旗標：用量上的布林優先，舊的 friend.customConfig 作後備；缺或非布林＝不明（呼叫端只認 === true）
const customFlagOf = f => (typeof f?.usage?.customConfig === 'boolean' ? f.usage.customConfig : f?.customConfig)

export function usageAccountOf(friend, roster) {
  if (!friend) return null
  const engine = engineOf(friend)
  if (engine !== 'claude') {
    const own = friend.node ? rosterAccountsOn(roster, engine, friend.node).filter(a => a.current) : []
    return own.length === 1 && own[0].email ? { vendor: engine, email: own[0].email } : { vendor: engine, email: '', unknown: true }
  }
  if (customFlagOf(friend) === true) return { ...UNKNOWN }
  const using = friend.node ? rosterAccountsOn(roster, 'claude', friend.node).filter(a => a.current) : []
  return using.length === 1 && using[0].email ? { vendor: 'claude', email: using[0].email } : { ...UNKNOWN }
}

/**
 * 獨立對話視窗（沒有名冊）查帳號：以名單視窗算好、跟名單快照一起送來的對照（夥伴編號 → 帳號）為準。
 * 但視窗內「合併後」的夥伴多了本機旗標（usage.customConfig，名單視窗算快照時看不到）：旗標是 true 的 Claude 視窗要蓋過快照＝帳號不明，
 * 否則內嵌窗格顯示「帳號不明」、獨立視窗卻顯示該台使用中帳號（錯帳號）。快照沒有這位夥伴時走同一條規則（沒有名冊＝帳號不明），不留空。
 */
export function usageAccountFromShare(friend, shared) {
  if (!friend) return null
  if (engineOf(friend) === 'claude' && customFlagOf(friend) === true) return usageAccountOf(friend, null)
  return shared?.[friend.id] ?? usageAccountOf(friend, null)
}
