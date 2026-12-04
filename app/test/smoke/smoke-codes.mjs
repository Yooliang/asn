// 冒煙假後台的夥伴代號（#2479 名字根治）：後台現在送出的名單視窗列與來信都帶夥伴代號，畫面端也只認代號，
// 所以假後台的回應要長成那個樣子：名單的視窗列沒寫 partner_id 就替它算一個固定的假代號，來信沒寫 from_partner_id 也一樣。
// 算法與測試用的假 relay（test/fake-relay.mjs）同一份：同一個「節點＋名字」永遠同一個代號，情境裡的對話鍵用 fid(節點, 名字) 組。
// 要刻意模擬「後台還沒登記好代號」就明寫 partner_id: null（來信寫 from_partner_id: null）。
// 這支只 import 假 relay，探測檔與各情境檔都可以放心 import（跟 smoke-lib 沒有互相等待的問題）。
import { PID, fid, withCodes } from '../fake-relay.mjs'

export { PID, fid, withCodes }

// 來信補寄件夥伴代號（沒帶就照寄件名算；明給 null＝後台換不出代號）
export const withMailCodes = m => (m && typeof m === 'object' && !('from_partner_id' in m) ? { ...m, from_partner_id: PID(m.from_node, m.from_agent) } : m)

// 整張假後台表：名單成員、來信補上代號（其他欄位原樣）；回新物件，不改傳進來的表
export function withTableCodes(table) {
  const out = { ...table }
  if (Array.isArray(out.relay_list?.members)) out.relay_list = { ...out.relay_list, members: out.relay_list.members.map(withCodes) }
  if (Array.isArray(out.relay_inbox?.messages)) out.relay_inbox = { ...out.relay_inbox, messages: out.relay_inbox.messages.map(withMailCodes) }
  return out
}
