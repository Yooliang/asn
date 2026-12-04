// 用量列上的帳號信箱（#2708）：從既有的帳號列表（account-roster.mjs 的 rosterAccountsOn）查「這位夥伴所在那台電腦現在使用中的 Claude 帳號」。
// 原則：寧可寫「帳號不明」也不顯示成別個帳號——
//   - 不是 Claude 的夥伴：回 null（用量列走「無用量資料」，不需要帳號）
//   - 自訂了 CLAUDE_CONFIG_DIR 的視窗（friend.customConfig === true）：它用的是另一份登入，不猜，回 null（不顯示帳號）
//   - 列表讀不到、那台沒有「使用中」的帳號、或同一台有不只一個「使用中」：回 { unknown: true }（畫面顯示「帳號不明」）
// 回 { vendor, email } 或 { vendor, email: '', unknown: true } 或 null。純函式，不碰網路。
import { rosterAccountsOn } from '../account/account-roster.mjs'

export function usageAccountOf(friend, roster) {
  if (!friend || (friend.engine && friend.engine !== 'claude')) return null
  if (friend.customConfig === true) return null
  const using = friend.node ? rosterAccountsOn(roster, 'claude', friend.node).filter(a => a.current) : []
  return using.length === 1 && using[0].email ? { vendor: 'claude', email: using[0].email } : { vendor: 'claude', email: '', unknown: true }
}
