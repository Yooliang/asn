// 用量列上的帳號信箱（#2708）：從既有的帳號列表（account-roster.mjs 的 rosterAccountsOn）查「這位夥伴所在那台電腦現在使用中的 Claude 帳號」。
// 原則：寧可寫「帳號不明」也不顯示成別個帳號——
//   - 不是 Claude 的夥伴：回 null（用量列走「無用量資料」，不需要帳號）
//   - 沒有「這個視窗是否用了自訂設定資料夾」的旗標（不是布林）：查到的「使用中帳號」可能不是那個視窗實際用的，
//     顯示錯帳號比不顯示糟（asn真 12-05 裁定）→ 一律「帳號不明」。本機視窗的用量已帶旗標（friend.usage.customConfig，
//     由 mergeLocalUsage 帶進來）；遠端視窗的用量來自後台、沒有旗標，因此一律「帳號不明」，待跟進單（旗標隨用量列上傳）。
//   - 旗標 === true：它用的是另一份登入，不猜，「帳號不明」
//   - 旗標 === false 才查：列表讀不到、那台沒有「使用中」的帳號、或同一台有不只一個「使用中」→「帳號不明」
// 回 { vendor, email } 或 { vendor, email: '', unknown: true } 或 null。純函式，不碰網路。
import { rosterAccountsOn } from '../account/account-roster.mjs'

const UNKNOWN = { vendor: 'claude', email: '', unknown: true }

export function usageAccountOf(friend, roster) {
  if (!friend || (friend.engine && friend.engine !== 'claude')) return null
  const flag = typeof friend.usage?.customConfig === 'boolean' ? friend.usage.customConfig : friend.customConfig   // 用量上的旗標優先，舊的 friend.customConfig 作後備
  if (flag !== false) return { ...UNKNOWN }
  const using = friend.node ? rosterAccountsOn(roster, 'claude', friend.node).filter(a => a.current) : []
  return using.length === 1 && using[0].email ? { vendor: 'claude', email: using[0].email } : { ...UNKNOWN }
}
