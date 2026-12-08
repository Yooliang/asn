// 輪詢進度時「這一輪查不到」怎麼辦（#2904、#3105）：夥伴操作（partner-ops-ui.mjs）與手機開新夥伴（mobile/launch-track.mjs）共用。
// 查詢丟錯沿用上一次讀到的那一列，不能當成「還沒被接手」；失敗原文由呼叫後端的出口寫進記錄，輪詢途中不另外記。
import { POLL_FAIL_MAX } from '../mobile/mobile-setup.mjs'
import { POLL_FAIL_TEXT } from './partner-ops.mjs'
import { rawMessage } from '../notice/plain-errors.mjs'

// 那台接手之後的狀態；pending（還沒被接手）與從沒讀到過的不算，照呼叫端原本的收尾
const TAKEN = ['taken', 'ok', 'unconfirmed']

// last＝上一次讀到的那一列；fails＝連續查詢失敗幾輪；why＝最後一次失敗的原文
export function createPollMemory() {
  const m = {
    last: null, fails: 0, why: '',
    // query() 回這一輪的那一列（沒有就空）；丟錯回上一次讀到的那一列
    async read(query) {
      try {
        const row = (await query()) ?? null
        m.last = row ?? m.last
        m.fails = 0
        return row
      } catch (e) {
        m.fails++
        m.why = rawMessage(e).trim() || '原因不明'
        return m.last
      }
    },
    // 接手過、而且現在查不到：進度要註明，到上限要改口
    blind: () => m.fails > 0 && TAKEN.includes(m.last?.status),
    // 進度那一句：接手過又連續幾輪查不到才註明
    note: text => (m.blind() && m.fails >= POLL_FAIL_MAX ? `${text}・${POLL_FAIL_TEXT}` : text),
  }
  return m
}
