import { TEXT as KNOWN_TEXT } from '../mobile/mobile-known-peers.mjs'
import { TEXT as KNOWN } from '../device/known-peers.mjs'

export const AUTH_PROGRAM = 'Claude Code 授權'
export const AUTH_TIMED_OUT_TEXT = '等太久了，授權逾時，可以按重來'
export const AUTH_AGAIN_TEXT = '授權碼沒有貼完整：請回授權頁把授權碼整串重新複製（中間的 # 也要），再貼一次'
export const NEED_PAIR_TEXT = '配對碼不對或已失效。請到那台再執行一次 asn-bridge remote pair 取新的配對碼'
export const OLD_KEY_TEXT = '那台記得的是舊的金鑰，請到那台重新配對（asn-bridge remote pair）'
export const DECLINED_TEXT = '你在手機上取消了授權'
export const CANCELLED_TEXT = '授權已取消'

export const SHORT_ID_RE = /^[0-9a-f]{12}$/
export const shortIdMark = id => `（編號 ${id}）`

export const ENTRY_TEXT = Object.freeze({
  newButton: '授權 Claude',
  anotherButton: '授權另一個帳號',
  rowButton: '重新授權',
  desktop: '請改用手機授權',
  noCaps: '那台需要更新，或還沒開遠端管理（請到手機或電腦版 ASN 的「設定 → 安全性」打開「允許我的其他設備」開頭的那一項）',
  offline: '那台的 ASN 現在沒有開著，等它上線再試',
  notInstalled: '那台還沒安裝 Claude Code，請先在那台安裝',
})

export const KEY_TEXT = Object.freeze({
  noKey: '那台還沒準備好：請確認那台的 ASN 已更新並正在執行，然後再試一次',
  noneMatch: '拿到的金鑰和那台螢幕上的指紋對不上，已經停止。請確認你看的是同一台；如果確定沒錯，後台可能出了問題，請先不要繼續',
  blocked: `這台已經被擋住。請到設定 → 設備，開那台的「詳情」按「${KNOWN.reaccept}」，再重新配對`,
  changed: `那台的金鑰和這邊記得的不一樣，已拒絕。如果你剛重裝過那台，請到設定 → 設備，開那台的「詳情」按「${KNOWN.reaccept}」，再到那台執行 asn-bridge remote pair 重新配對`,
  unsupported: '後台還不支援，請稍後再試',
  notFound: '找不到這台設備（它不在你的帳號底下）',
  none: KNOWN_TEXT.noneOption,
  wrong: KNOWN_TEXT.wrong,
  locked: KNOWN_TEXT.lockedNow,
  failed: KNOWN_TEXT.failed,
})

export const FLOW_TEXT = Object.freeze({
  badCode: '配對碼要是那台螢幕上的 16 個字，請再看一次',
  already: '那台已經有一個授權在進行，請等它結束後再按重來',
  expired: '這次授權要求已經過期，請按重來',
  bad: '收到的內容驗不過，沒有顯示。請按重來；如果一直這樣，請告訴開發團隊',
  urlIncomplete: '授權頁的網址不完整，請按重來',
  several: '同時出現了好幾個一樣的授權要求，這次沒有送出任何東西，請按重來',
  untrusted: '還沒核對過那台的指紋，請先核對',
})

export const isNeedPair = text => text === NEED_PAIR_TEXT || text === OLD_KEY_TEXT
export const isCancelled = text => text === DECLINED_TEXT || text === CANCELLED_TEXT
