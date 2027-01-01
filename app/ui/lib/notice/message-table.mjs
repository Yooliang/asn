import { ROSTER_FAIL_TEXT, ROSTER_FAIL_ACTION, ROSTER_FAIL_ACTION_BUSY } from '../roster/roster-fail-bar.mjs'
import { BELL_DOWN_ACTION, BELL_DOWN_TEXT, LINK_DOWN_TEXT, LINK_REPLACED_TEXT } from '../web/web-bell.mjs'
import { LOGIN_NOT_SAVED_ACTION, LOGIN_NOT_SAVED_TEXT, RELOGIN_BAR_ACTION } from '../account/login.mjs'
import { SYS_ALERT_TEXT, SYS_ALERT_ACTION, SYS_ALERT_ACTION_BUSY } from './sys-alert-bar.mjs'
import { PARTNER_SYNC_TEXT, PARTNER_SYNC_ACTION, PARTNER_SYNC_ACTION_BUSY, PARTNER_DIRECTORY_TEXT, PARTNER_DIRECTORY_ACTION } from '../partner/partner-sync-bar.mjs'
import { SAVE_FAIL_ACTION, SAVE_FAIL_ACTION_BUSY } from '../settings/save-health.mjs'

import { BAR_PRIORITY } from '../status/bar-status.mjs'
import { SAVED_OK_TEXT } from '../photo/photo-inline.mjs'
import { MEMBER_NOT_FRIEND } from '../rooms/groups.mjs'
import { REMOTE_MESSAGES } from './message-remote.mjs'
import { COPIED_TEXT, COPY_FAILED_TEXT } from '../chat/copy-actions.mjs'
import { SETTINGS_UNREAD_TEXT } from '../settings/settings-load.mjs'

const P = Object.freeze({ ...BAR_PRIORITY, rosterFail: 60, saveFail: 63, askPending: 80, relogin: 75, notSaved: 65, partnerDirectory: 59, sysAlert: 58, partnerSync: 57, updateFailed: 55, updating: 41, updateAvailable: 40 })

export const PLACES = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F'])
export const PLACE_NAME = Object.freeze({ A: '視窗頂端橫幅', B: '訊息串系統訊息', C: '對話底部狀態列', D: '通知分頁', E: '選項框', F: '右下角小視窗（電腦）／新訊息橫幅（手機）／瀏覽器通知（網頁）' })
export const LEVELS = Object.freeze(['danger', 'warn', 'info', 'plain'])
export const LEVEL_NAME = Object.freeze({ danger: '危險', warn: '警告', info: '資訊', plain: '一般' })
export const BACKGROUNDS = Object.freeze(['F', '系統通知', '推播'])
export const SLOT_TYPES = Object.freeze(['夥伴名', '電腦名', '檔名', '白話'])
export const D_THRESHOLDS = Object.freeze({ danger: 0, warn: 30, info: 60, plain: 99 })
export const PUSH_THRESHOLD = 70
export const ADJUST_MUTE = -100
export const ADJUST_MAX = 99
export const DANGER_MIN_PRIORITY = 80
export const SECONDS_AUTO = 'auto'
export const ACK_ACTION = '知道了'
const UPDATE_ACTION = '更新'
const UPDATE_RETRY_ACTION = '重試'

const PLAIN_TEXT = Object.freeze({ text: '白話' })

const CAMERA_MISS = '打不開相機：請到手機的「設定 → 應用程式 → ASN → 權限」確認相機已允許；也可以改按「傳照片」從相簿選。'

export const MESSAGES = Object.freeze([
  Object.freeze({
    key: 'waiting_reply', group: 'waiting', tone: 'plain', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 3,
    text: '✎ 已送出，等對方回信…', slots: {},
    when: '信送出後，那位夥伴還沒回信時；只顯示 3 秒，還在等也不再出現，直到下一次送出',
  }),
  Object.freeze({
    key: 'save_done', group: 'save', tone: 'ok', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.save, seconds: 5,
    text: SAVED_OK_TEXT, slots: {},
    when: '附件或照片存檔成功；不寫存到哪、不留記錄',
  }),
  Object.freeze({
    key: 'save_failed', group: 'save', tone: 'fail', record: undefined,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '{text}', slots: { text: '白話' },
    when: '附件存檔、分享失敗；白話一句，原文只進 log；失敗會留記錄',
  }),
  Object.freeze({
    key: 'photo_step', group: 'photo', tone: 'working', record: undefined,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.progress, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '一次送多張照片時，目前傳到第幾張；傳完撤回',
  }),
  Object.freeze({
    key: 'photo_done', group: 'photo', tone: 'plain', record: undefined,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 5,
    text: '{text}', slots: { text: '白話' },
    when: '照片送完的摘要（全部成功）',
  }),
  Object.freeze({
    key: 'photo_failed', group: 'photo', tone: 'fail', record: undefined,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '{text}', slots: { text: '白話' },
    when: '照片送出或截圖失敗，或送出摘要裡有失敗的；留記錄',
  }),
  Object.freeze({
    key: 'photo_busy', group: 'photo', tone: 'plain', record: undefined,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 5,
    text: '還在傳前面選的照片，傳完再貼。', slots: {},
    when: '前一批照片還在傳時又貼上新的，不插隊',
  }),
  Object.freeze({
    key: 'camera_miss', group: 'camera', tone: 'fail', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: CAMERA_MISS, slots: {},
    when: '手機按了拍照但相機沒開起來（兩秒內就回到 ASN）；不留記錄',
  }),
  Object.freeze({
    key: 'jump_note', group: 'jump', tone: 'plain', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 5,
    text: '{text}', slots: { text: '白話' },
    when: '點引用、跳到原訊息時找不到、太舊或載入失敗的一句白話；不留記錄',
  }),
  Object.freeze({
    key: 'jump_loading', group: 'jump', tone: 'working', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.progress, seconds: 0,
    text: '正在往前載入第 {n} 則…', slots: { n: '白話' },
    when: '跳到很舊的訊息、正在往前載入；載到或失敗就撤回',
  }),
  Object.freeze({
    key: 'member_not_friend', group: 'member', tone: 'plain', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 5,
    text: MEMBER_NOT_FRIEND, slots: {},
    when: '點群組成員但對方不在你的夥伴名單裡',
  }),
  Object.freeze({
    key: 'op_working', group: 'op', tone: 'working', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.progress, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '夥伴操作進行中（開新夥伴、重開、換引擎…）；一個鍵一次只顯示一則，結束撤回',
  }),
  Object.freeze({
    key: 'op_done', group: 'op', tone: 'ok', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.progress, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '夥伴操作完成的那一句',
  }),
  Object.freeze({
    key: 'op_failed', group: 'op', tone: 'fail', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '夥伴操作失敗的那一句；記錄由操作交接另寫',
  }),
  Object.freeze({
    key: 'voice_plain', group: 'voice', tone: 'plain', record: undefined,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.voice, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '語音與通話的提示（聽、說、朗讀中）；只有看得到的窗格才說',
  }),
  Object.freeze({
    key: 'voice_failed', group: 'voice', tone: 'fail', record: undefined,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.voice, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '語音與通話失敗的那一句；新的才留記錄',
  }),
  Object.freeze({
    key: 'remote_info', group: 'remote', tone: 'info', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.remoteInfo, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '看或打字別台電腦畫面時，純資訊那一句（最低）',
  }),
  Object.freeze({
    key: 'remote_ask', group: 'remote', tone: 'ask', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.remoteHint, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '看或打字別台畫面：等對方允許那一句（快到期時帶固定尾巴）',
  }),
  Object.freeze({
    key: 'remote_warn', group: 'remote', tone: 'warn', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.remoteHint, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '看或打字別台畫面：已結束或快到期的提醒',
  }),
  Object.freeze({
    key: 'remote_danger', group: 'remote', tone: 'danger', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.remoteTyping, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '打字送不出去的紅字（最優先）',
  }),
  Object.freeze({
    key: 'being_viewed', group: 'viewed', tone: 'danger', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: 'view',
    level: 'danger', priority: P.beingViewed, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '別台電腦正在遠端看這台的夥伴終端；結束就撤回；後台已寄「view」，本機不寫通知分頁',
  }),
  Object.freeze({
    key: 'archive_done', group: 'archive', tone: 'ok', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    text: '{text}', slots: { text: '白話' },
    when: '封存或取消封存做完；成功也要說一聲（舊版就會說，這張不改行為）',
  }),
  Object.freeze({
    key: 'archive_failed', group: 'archive', tone: 'fail', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '{text}', slots: { text: '白話' },
    when: '封存或取消封存失敗（成功不說）；白話一句，原文只進 log',
  }),
  Object.freeze({
    key: 'usage_recalc_failed', group: 'recalc', tone: 'fail', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '{text}', slots: { text: '白話' },
    when: '用量重新計算失敗；條上的數字保留舊的',
  }),
  Object.freeze({
    key: 'usage_since_done', group: 'since', tone: 'ok', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    text: '{text}', slots: { text: '白話' },
    when: '重新起算成功；數字立刻從 0 起',
  }),
  Object.freeze({
    key: 'usage_since_failed', group: 'since', tone: 'fail', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '{text}', slots: { text: '白話' },
    when: '重新起算失敗；手機抽屜鈕上方另留同一句',
  }),
  Object.freeze({
    key: 'usage_hint_ok', group: 'usagehint', tone: 'ok', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    text: '{text}', slots: { text: '白話' },
    when: '按了灰掉的用量鈕時說明原因（忙著、離線）：一句白話',
  }),
  Object.freeze({
    key: 'copy_done', group: 'copy', tone: 'ok', record: false,
    adjustable: false, place: ['C'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 3,
    text: COPIED_TEXT, slots: {},
    when: '在對話裡複製訊息或程式碼成功',
  }),
  Object.freeze({
    key: 'copy_failed', group: 'copy', tone: 'fail', record: false,
    adjustable: false, place: ['C', 'A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: COPY_FAILED_TEXT, slots: {}, action: ACK_ACTION,
    when: '在對話裡複製失敗；原文只進 log',
  }),
  Object.freeze({
    key: 'share_failed', group: 'copy', tone: 'fail', record: false,
    adjustable: false, place: ['C', 'A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '分享沒有成功，請改用「複製」。', slots: {}, action: ACK_ACTION,
    when: '在對話裡分享訊息失敗；原文只進 log',
  }),
  Object.freeze({
    key: 'page_failed', group: 'page_failed', tone: 'fail', record: false,
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '{text}', slots: { text: '白話' }, action: ACK_ACTION,
    when: '名單、設定、手機各頁與對話視窗裡，剛做完的動作失敗（釘選滿、夥伴操作失敗、封存失敗、本機確認失敗、設備改名失敗、離開後清不掉金鑰）；這些頁面成功不說；白話一句，原文只進 log',
  }),
  Object.freeze({
    key: 'room_left', group: 'room_left', tone: 'fail', record: false,
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 'auto',
    text: '你已經不在群組「{room}」了', slots: { room: '白話' }, action: ACK_ACTION,
    when: '被主持人移出群組，或在自己的另一台設備退出；這台自己按退出的不說，重新打開時不補講',
  }),
  Object.freeze({
    key: 'roster_upload_failed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.rosterFail, seconds: 0,
    text: ROSTER_FAIL_TEXT, slots: {}, action: ROSTER_FAIL_ACTION, actionBusy: ROSTER_FAIL_ACTION_BUSY,
    when: '這台的夥伴名單連續上傳失敗滿 5 分鐘；成功一次就撤回',
  }),
  Object.freeze({
    key: 'relogin_needed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.relogin, seconds: 0,
    text: '{text}', slots: { text: '白話' }, action: RELOGIN_BAR_ACTION,
    when: '這台已有節點金鑰、收發信照常，但登入掉了；按 × 就先不再提，登入之後又掉才會再出現；電腦與手機各自給「這台電腦」或「這支手機」的那一句',
  }),
  Object.freeze({
    key: 'settings_unread',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.notSaved, seconds: 0,
    text: SETTINGS_UNREAD_TEXT, slots: {}, action: ACK_ACTION,
    when: '開啟 ASN 時，個人設定被別的程式占住，等 5 秒還是讀不到；這次用預設值，改了也不存',
  }),
  Object.freeze({
    key: 'login_not_saved',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.notSaved, seconds: 0,
    text: LOGIN_NOT_SAVED_TEXT, slots: {}, action: LOGIN_NOT_SAVED_ACTION,
    when: '換到新憑證卻存不下來；「需要重新登入」成立時不顯示這則；按 × 只在這次啟動期間不再顯示',
  }),
  Object.freeze({
    key: 'store_failed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.saveFail, seconds: 0,
    text: '{text}', slots: { text: '白話' }, action: SAVE_FAIL_ACTION, actionBusy: SAVE_FAIL_ACTION_BUSY,
    when: '設定或對話存不進這台設備（硬碟滿了、資料夾不能寫、檔案被別的程式占用），5 秒後再存一次還是不行；之後每 30 秒自己再存，存成就撤回',
  }),
  Object.freeze({
    key: 'web_bell_down',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: BELL_DOWN_TEXT, slots: {}, action: BELL_DOWN_ACTION,
    when: '網頁版的即時通知連續連不上、退避重連到上限後停下；按「重新連線」或回到前景再連，連上就撤回',
  }),
  Object.freeze({
    key: 'web_link_down',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: LINK_DOWN_TEXT, slots: {}, action: BELL_DOWN_ACTION,
    when: '網頁版的常駐連線超過 5 分鐘沒接上，而且舊的即時通知也沒連著；背景會一直自己重連，接上並補完漏掉的信就撤回；按「重新連線」馬上再連',
  }),
  Object.freeze({
    key: 'link_replaced',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: LINK_REPLACED_TEXT, slots: {}, action: BELL_DOWN_ACTION,
    when: '這台的即時連線被同一台的另一條新連線接走；舊的即時通知照常，新信照樣到；按「重新連線」馬上再連一次，剛按過又被接走就不再出現，等約 10 分鐘自己再連；開始重連就撤回',
  }),
  Object.freeze({
    key: 'sys_alert_failed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.sysAlert, seconds: 0,
    text: SYS_ALERT_TEXT, slots: {}, action: SYS_ALERT_ACTION, actionBusy: SYS_ALERT_ACTION_BUSY,
    when: '自動發佈的告警沒能送到群組（後台不接受或試了 24 小時都沒寄成）；只有設了群組的那台電腦會出現；恢復就撤回',
  }),
  Object.freeze({
    key: 'partner_sync_failed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.partnerSync, seconds: 0,
    text: PARTNER_SYNC_TEXT, slots: {}, action: PARTNER_SYNC_ACTION, actionBusy: PARTNER_SYNC_ACTION_BUSY,
    when: '夥伴資料連續同步失敗滿 30 分鐘；成功一次就撤回；只有電腦版有',
  }),
  Object.freeze({
    key: 'partner_directory_failed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.partnerDirectory, seconds: 0,
    text: PARTNER_DIRECTORY_TEXT, slots: {}, action: PARTNER_DIRECTORY_ACTION,
    when: '夥伴資料檔一直讀不成、收信暫停；按鈕開記錄資料夾；只有電腦版有',
  }),
  Object.freeze({
    key: 'update_available',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'info', priority: P.updateAvailable, seconds: 0,
    text: '{text}', slots: { text: '白話' }, action: UPDATE_ACTION,
    when: '有新版本；電腦版按「更新」才下載安裝，網頁版按「更新」重新載入；手機由商店更新，不出現',
  }),
  Object.freeze({
    key: 'update_running',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'info', priority: P.updating, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '正在下載與安裝新版；文字寫目前進度；做完或失敗就換成別的列',
  }),
  Object.freeze({
    key: 'update_failed',
    adjustable: false, place: ['A'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.updateFailed, seconds: 0,
    text: '更新失敗：{text}', slots: { text: '白話' }, action: UPDATE_RETRY_ACTION,
    when: '下載或安裝新版失敗；白話原因，按「重試」再更新一次',
  }),
  Object.freeze({
    key: 'ask_pending',
    adjustable: false, place: ['E'], also: [], entry: '', background: '系統通知', backend: 'waiting',
    level: 'warn', priority: P.askPending, seconds: 0,
    text: '{peer} 等待選擇', slots: { peer: '夥伴名' }, action: '前往',
    when: '夥伴提問、要權限或要確認外來訊息，等你回答；回答或處理後才消失，不可按 × 關',
  }),
  Object.freeze({
    key: 'mail_unshown',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: '有一封信無法顯示，已跳過（詳見記錄）', slots: {},
    when: '收信時某一封一再處理失敗、放棄時，在寄件夥伴的對話留一行',
  }),
  Object.freeze({
    key: 'mail_orphan',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '「{peer}」寄來的信對不到任何夥伴，先收在這裡', slots: { peer: '夥伴名' },
    when: '信上沒有寄件夥伴代號、收進「通知」對話時',
  }),
  Object.freeze({
    key: 'mail_unaddressed',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{peer} 寄來的信沒有指定收件人', slots: { peer: '夥伴名' },
    when: '沒指定收件視窗、由橋交給本人的信',
  }),
  Object.freeze({
    key: 'command_reply',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '在夥伴對話裡下的指令，系統的回覆寫回同一個對話',
  }),
  Object.freeze({
    key: 'chat_note_event',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: '{peer}{text}', slots: { peer: '夥伴名', text: '白話' },
    when: '後台寄來的換班與遠端操作結果（換班、操作失敗），寫在那位夥伴的對話',
  }),
  Object.freeze({
    key: 'chat_note_ask',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{text}', slots: PLAIN_TEXT,
    when: '後台寄來的詢問框結果（允許、永遠允許、拒絕），整句就是文字，不接夥伴名',
  }),
  Object.freeze({
    key: 'model_missed',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{text}', slots: PLAIN_TEXT,
    when: '本機開背景夥伴時選的型號沒起來，重開 ASN 後改用別的型號，寫在那位夥伴的對話',
  }),
  Object.freeze({
    key: 'chat_note_unknown',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{text}', slots: PLAIN_TEXT,
    when: '後台寄來、這一版還不認得代碼的小字，內文由後台生成',
  }),
  Object.freeze({
    key: 'room_system',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '群組裡系統發的訊息，內文由後台生成',
  }),
  Object.freeze({
    key: 'room_unmatched_one',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{names} 不在這個群組，這則沒有點到他。', slots: { names: '白話' },
    when: '在群組點名的一個人不在群組裡，只留在自己這台的畫面',
  }),
  Object.freeze({
    key: 'room_unmatched_many',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{names} 不在這個群組，這則沒有點到他們。', slots: { names: '白話' },
    when: '在群組點名的好幾個人不在群組裡，只留在自己這台的畫面',
  }),
  Object.freeze({
    key: 'room_mention_over',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '一則最多點名 8 位，{names} 沒有點到。請再傳一則點他們。', slots: { names: '白話' },
    when: '在群組一則點名超過 8 位，只留在自己這台的畫面',
  }),
  Object.freeze({
    key: 'room_out_of_cards',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{names} 沒有收到這則，你的額度不夠了。請主人補，補好再傳一次。', slots: { names: '白話' },
    when: '在群組點名別人的 AI，但自己對他的卡用完了，只留在自己這台的畫面',
  }),
  Object.freeze({
    key: 'send_failed',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: '沒有傳出去：{text}', slots: { text: '白話' },
    when: '照片或檔案沒有傳出去；原因是白話一句',
  }),
  Object.freeze({
    key: 'attach_lack',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: '{text}', slots: { text: '白話' },
    when: '信寄出了但附件沒附上；寫缺哪一個',
  }),
  Object.freeze({
    key: 'send_lost',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 0,
    text: '訊息沒有送到：{text}', slots: { text: '白話' },
    when: '文字或震動寄不出去',
  }),
  Object.freeze({
    key: 'nudge_in',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '{peer} 傳送了一個震動。', slots: { peer: '夥伴名' },
    when: '收到夥伴的震動',
  }),
  Object.freeze({
    key: 'nudge_out',
    adjustable: false, place: ['B'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 0,
    text: '你已傳送震動。', slots: {},
    when: '自己送出震動',
  }),
  Object.freeze({
    key: 'new_msg',
    adjustable: false, place: ['F'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    title: '{peer}', text: '{line}', slots: { peer: '夥伴名', line: '白話' },
    when: '收到夥伴的新訊息、那段對話不在眼前；設定關掉「右下角通知」就不跳；手機不跳橫幅，只照設定震動',
  }),
  Object.freeze({
    key: 'nudge_in_toast',
    adjustable: false, place: ['F'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    title: '{peer}', text: '傳送了一個震動', slots: { peer: '夥伴名' },
    when: '收到夥伴的震動、那段對話不在眼前',
  }),
  Object.freeze({
    key: 'login_ok',
    adjustable: false, place: ['F'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    title: '{peer}', text: '已經登入', slots: { peer: '夥伴名' },
    when: '夥伴登入完成',
  }),
  Object.freeze({
    key: 'login_many',
    adjustable: false, place: ['F'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    title: '{peer}', text: '和另外 {n} 位夥伴已經登入', slots: { peer: '夥伴名', n: '白話' },
    when: '超過三位夥伴同時登入（例如一台電腦剛開機），只跳一則、只響一聲',
  }),
  Object.freeze({
    key: 'context_near_full',
    adjustable: false, place: ['F'], also: [], entry: '', background: '', backend: '',
    level: 'warn', priority: P.failure, seconds: 4,
    title: '{peer}', text: '{peer} 的上下文已用 {pct}%，快要壓縮了', slots: { peer: '夥伴名', pct: '白話' },
    when: '夥伴的上下文快滿了；要人處理，同時進通知分頁，右下角通知關掉、手機前景或背景也照記（只記不跳）；手機不再跳頂端橫幅，改在那位夥伴對話的最下面出現「換班接手」卡片（用量降回門檻、夥伴離線或換班完成就消失）；通知分頁歸「交接」，跟其他通知同一種列，點了開那位夥伴的對話',
  }),
  Object.freeze({
    key: 'digest_msgs',
    adjustable: false, place: ['F'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    title: '{peer}', text: '收到 {n} 封你不在時代收的信', slots: { peer: '夥伴名', n: '白話' },
    when: '開啟時一次收到多封代收的信，只跳一則摘要',
  }),
  Object.freeze({
    key: 'launch_ok',
    adjustable: false, place: ['F'], also: [], entry: '', background: '', backend: '',
    level: 'plain', priority: P.other, seconds: 4,
    title: '「{peer}」在那台開好了', text: '型號：{model}', slots: { peer: '夥伴名', model: '白話' },
    when: '替別台開的夥伴開好了，那台回報了實際型號',
  }),
  ...REMOTE_MESSAGES,
])
