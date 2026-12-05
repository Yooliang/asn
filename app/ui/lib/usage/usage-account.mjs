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

export function usageAccountOf(friend, roster) {
  if (!friend) return null
  const engine = String(friend.engine || 'claude').toLowerCase()
  if (engine !== 'claude') {
    const own = friend.node ? rosterAccountsOn(roster, engine, friend.node).filter(a => a.current) : []
    return own.length === 1 && own[0].email ? { vendor: engine, email: own[0].email } : { vendor: engine, email: '', unknown: true }
  }
  const flag = typeof friend.usage?.customConfig === 'boolean' ? friend.usage.customConfig : friend.customConfig   // 用量上的旗標優先，舊的 friend.customConfig 作後備
  if (flag === true) return { ...UNKNOWN }
  const using = friend.node ? rosterAccountsOn(roster, 'claude', friend.node).filter(a => a.current) : []
  return using.length === 1 && using[0].email ? { vendor: 'claude', email: using[0].email } : { ...UNKNOWN }
}
