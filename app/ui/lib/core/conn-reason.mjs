import { isConnectFailed, isTimeout } from '../notice/plain-errors.mjs'
import { SUSPENDED_TEXT, isSuspended } from '../notice/suspended.mjs'

export function connReason(e) {
  const m = String(e?.message ?? e ?? '')
  if (isTimeout(m)) return '請求逾時'
  if (isSuspended(e)) return SUSPENDED_TEXT
  if (/HTTP 401|HTTP 403|unauthorized|forbidden/i.test(m)) return '憑證被拒（請重新登入或重新設定）'
  if (/HTTP 5\d\d/.test(m)) return '後台暫時出錯'
  if (/格式不對/.test(m)) return '本機送出的資料格式不對（詳見記錄）'
  if (/HTTP 400/.test(m)) return '後台拒絕了這次請求'
  if (isConnectFailed(m) || /network|dns|connect/i.test(m)) return '連不上後台（請檢查網路或代理）'
  if (/save|儲存|寫入/i.test(m)) return '本機存檔失敗（磁碟滿了或檔案被占用？）'
  return ''
}
