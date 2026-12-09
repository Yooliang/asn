// 電腦窄版對話頁的「手機長相」純邏輯（#3179 階段 4 的 PR-1；掛上去是 PR-2，通知內頁是 3c）。
// 擁有者 12-10：窄版對話內容照手機現有畫面——標題列（返回、頭像、名字、狀態行、⋯）、⋯ 選單、對話窗格的手機參數，沒有對話分頁列、沒有電腦的功能列與麥克風。
// 手機最終會改用電腦窄版（階段 5），所以這裡是「新的窄版元件」，不改任何手機檔；判斷用的純函式全部 import 手機現在就在用的那幾份
// （lib/chat／call／partner／notice 底下的共用函式），不抄第二份。手機改了畫面，由 test/ui/narrow-phone-drift.test.mjs 逼窄版跟著改（過渡期）。
// 不碰 DOM、不認識名單頁：呼叫端把夥伴、外觀、問答框那行字、能做的操作交進來。
import { MOBILE_FIXED_LOOK } from '../settings/look-info.mjs'
import { headTone } from '../call/head-tone.mjs'
import { nameplateView, chatGroupItems } from '../chat/actionbar.mjs'
import { plateWaiting } from '../notice/ask-box.mjs'
import { friendStatusText } from '../partner/partner-status.mjs'
import { buildPartnerMenu } from '../partner/partner-menu.mjs'
import { sharedWhy } from '../partner/partner-ops.mjs'

// 對話窗格（chat-pane）在手機上固定的那幾個參數：窄版的對話頁（好友、群組）與 3c 的通知內頁都掛這一份，不各寫一次。
// 沒有功能列（noBar）、有相機（camera）、手機長相的輸入區（phone）、頭像與泡泡與工具列的位置固定（MOBILE_FIXED_LOOK，不跟使用者在設定裡選的外觀走）、
// 合併視窗（winMode）、忙碌提醒改由標題列黃底表達（hideBusyWarn）、Enter 不送出（enterSends）、不搶焦點（active；是不是正在看由呼叫端另給 viewActive）
export const NARROW_CHAT_PANE_PROPS = Object.freeze({
  noBar: true, camera: true, phone: true, winMode: 'merged', hideBusyWarn: true, enterSends: false, active: false,
  dpMode: MOBILE_FIXED_LOOK.dpMode, bubble: MOBILE_FIXED_LOOK.bubble, toolbar: MOBILE_FIXED_LOOK.toolbar,
})

const text = v => String(v ?? '')

/**
 * 標題列的檢視模型：和手機對話頁 m.html 的標題列同一組判斷。
 * friend＝名單上的夥伴（好友或群組）；skin＝外觀（'line' 才有通話／喚醒鈕與忙碌小標籤）；askLine＝這位夥伴停著等人選時名字下那行字（沒有就空字串）；
 * hasOps＝⋯ 選單有沒有項目；wake＝離線可喚醒（headCallView 的結果是 'wake'）；
 * call＝對話窗格的通話鈕狀態 { show, displayOnly, disabled } 或 null；term＝「看終端」那顆 { label, line, on } 或 null；offline＝群組的「N 人離線」{ label, aria, title, items } 或 null
 */
export function narrowHeadView({ friend, skin = 'aero', askLine = '', hasOps = false, wake = false, call = null, term = null, offline = null } = {}) {
  if (!friend) return null
  const line = skin === 'line'
  const room = friend.room === true
  const tone = headTone(friend.status, friend)
  const plate = plateWaiting(nameplateView(friend), askLine)
  const ask = text(askLine)
  return {
    room,
    // 標題列底色：忙碌黃、離線灰（群組沒有離線底色）；現代外觀的名牌版型（m-plate-head）一律掛上，復古外觀由樣式把名牌藏起來
    rootClass: { 'is-busy': tone === 'busy', 'is-offline': !room && tone === 'offline', 'm-plate-head': true },
    plate: { ...plate, aria: hasOps ? `${plate.aria}，更多操作` : plate.aria, disabled: !hasOps, busyTag: line && plate.busy === true, count: line && room ? text(friend.psm) : '' },
    status: room ? { kind: 'room', text: text(friend.psm), psm: '' } : ask ? { kind: 'ask', text: ask, psm: '' } : { kind: 'friend', text: friendStatusText(friend), psm: text(friend.psm) },
    more: hasOps === true,
    term: term ?? null,
    offline: room ? offline : null,
    call: line && call?.show === true && call.displayOnly !== true && !wake ? { disabled: call.disabled === true } : null,
    wake: line && !room && wake === true,
  }
}

/**
 * ⋯ 選單的檢視模型：項目、順序、變灰的說明都用手機同一份（buildPartnerMenu 的 phone 入口＋sharedWhy＋chatGroupItems）。
 * friend＝選單對象；ctx＝loadOpsContext 的結果；usage＝用量那一列 { label } 或 null（關掉用量列後才有，放第一項）。
 * 回 { title, usage, notes, rows, groups }：notes＝同一個原因只在選單最上方寫一次；rows＝管理項目（喚醒、切換模型排最前）；groups＝邀請、群組三項（排在管理項目之後）
 */
export function narrowOpsView({ friend, ctx = {}, usage = null } = {}) {
  if (!friend) return { title: '', usage: null, notes: [], rows: [], groups: [] }
  const shared = sharedWhy(buildPartnerMenu(friend, ctx, 'phone'))
  return { title: text(friend.nick), usage: usage ?? null, notes: shared.notes, rows: shared.rows, groups: chatGroupItems(friend) }
}

/** ⋯ 有沒有東西可開：管理項目或群組項目任一有就有（和手機 v-if="opsItems.length || groupItems.length" 同義） */
export const narrowHasOps = view => !!view && (view.rows.length > 0 || view.groups.length > 0)
