import { ROSTER_FAIL_TEXT, ROSTER_FAIL_ACTION } from '../roster/roster-fail-bar.mjs'

import { BAR_PRIORITY } from '../status/bar-status.mjs'

const P = Object.freeze({ ...BAR_PRIORITY, rosterFail: 60, askPending: 80 })

export const PLACES = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F'])
export const PLACE_NAME = Object.freeze({ A: '視窗頂端橫幅', B: '訊息串系統訊息', C: '對話底部狀態列', D: '通知分頁', E: '選項框', F: '右下角小視窗' })
export const LEVELS = Object.freeze(['danger', 'warn', 'info', 'plain'])
export const LEVEL_NAME = Object.freeze({ danger: '危險', warn: '警告', info: '資訊', plain: '一般' })
export const BACKGROUNDS = Object.freeze(['F', '系統通知', '推播'])
export const SLOT_TYPES = Object.freeze(['夥伴名', '電腦名', '檔名', '白話'])
export const D_THRESHOLDS = Object.freeze({ danger: 0, warn: 30, info: 60, plain: 90 })
export const PUSH_THRESHOLD = 70
export const ADJUST_MUTE = -100
export const ADJUST_MAX = 99
export const DANGER_MIN_PRIORITY = 80
export const SECONDS_AUTO = 'auto'

export const MESSAGES = Object.freeze([
  Object.freeze({
    key: 'waiting_reply',
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 3,
    text: '✎ 已送出，等對方回信…', slots: {},
    when: '信送出後，那位夥伴還沒回信時；只顯示 3 秒，還在等也不再出現，直到下一次送出',
  }),
  Object.freeze({
    key: 'save_done',
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.save, seconds: 5,
    text: '已儲存', slots: {},
    when: '附件或照片存檔成功；不寫存到哪、不留記錄',
  }),
  Object.freeze({
    key: 'roster_upload_failed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.rosterFail, seconds: 0,
    text: ROSTER_FAIL_TEXT, slots: {}, action: ROSTER_FAIL_ACTION,
    when: '這台的夥伴名單連續上傳失敗滿 5 分鐘；成功一次就撤回',
  }),
  Object.freeze({
    key: 'ask_pending',
    adjustable: false, place: ['E'], also: [], entry: 'A', background: '系統通知', backend: 'waiting',
    level: 'warn', priority: P.askPending, seconds: 0,
    text: '{peer} 等待選擇', slots: { peer: '夥伴名' }, action: '前往',
    when: '夥伴提問、要權限或要確認外來訊息，等你回答；回答或處理後才消失，不可按 × 關',
  }),
])
