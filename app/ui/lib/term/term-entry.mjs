import { STUCK_SCREENS } from '../launch/stuck-screens.mjs'

// 聊天頁的終端入口（#900／#901／#902）：只有在共用終端服務裡的夥伴才有「終端」按鈕（放在上面那排大按鈕的第 2 格），
// 更新前開的舊夥伴照舊是前台顯示／後台隱藏，下面常駐一行小字請本人重新開一次。打開終端時占滿訊息區，關掉回到原本的捲動位置。
// 「在不在服務裡」由電腦端回答（term_view_available，只回是或否）；查不到（null）時當作不在，但不顯示那行小字。

export const TERM_LABEL = '終端'
export const TERM_TIP = '在 ASN 裡看這位夥伴的終端（再按一次回到訊息）'
export const TERM_BACK_TIP = '回到訊息'
// 上排第 2 個大按鈕（在共用終端服務裡的夥伴）：看訊息時寫「終端」、看終端時寫「訊息」，圖示跟著換（不只靠按下去的顏色）
// 本機與別台電腦的夥伴用同樣的字（#1029 前是「看終端」「看訊息」，別台是「看畫面」）
// 對話圖示：專案裡沒有專用的訊息圖示，借用 ab-window.svg（視窗裡有文字行，最接近「訊息」）
export const TERM_BTN_TERM = { label: '終端', icon: '../../img/ab-term.svg' }
export const TERM_BTN_MSG = { label: '訊息', icon: '../../img/ab-window.svg' }
/** 手機對話頁的切換鈕（一顆、放在下方圖示列最後面；擁有者 11-10）：寫「按了會去哪裡」——看對話時是「終端」、看終端時是「對話」。不做選中樣式 */
// line＝現代外觀用的線條圖示（lib/chat/line-icons.mjs），Aero 照舊用 icon 的圖檔
export const M_TERM_TOGGLE = { toTerm: { label: '終端', icon: TERM_BTN_TERM.icon, line: 'term' }, toChat: { label: '對話', icon: TERM_BTN_MSG.icon, line: 'msg' } }
/** shown：終端正開著 → 回這顆按鈕要顯示的（按了會去的地方） */
export const mTermToggle = shown => (shown === true ? M_TERM_TOGGLE.toChat : M_TERM_TOGGLE.toTerm)
/** shown：終端畫面是不是正開著。回這一格要顯示的字與圖示（按了會去的地方） */
export function termButtonView(shown, customLabel = '') {
  // 開著：一律「訊息」＋對話圖示（本機終端與別台一致，只靠第 2 格切回訊息）
  if (shown === true) return { ...TERM_BTN_MSG }
  // 關著：有自訂字就用（別台夥伴，#968；現在也是「終端」），圖示同終端；本機服務裡的夥伴是「終端」
  if (typeof customLabel === 'string' && customLabel !== '') return { label: customLabel, icon: TERM_BTN_TERM.icon }
  return { ...TERM_BTN_TERM }
}
export const TERM_REOPEN_NOTE = '重新開一次這位夥伴，就能在 ASN 裡看終端'
/** 暫時接不回（背景重試中）：不叫人重開 */
export const TERM_WAITING_NOTE = '正在重新連上終端，稍候會自己恢復'
/** 詳情「終端」那一列的字（和上排第 2 格同一份狀態：已接上／暫時接不回／確定不在） */
export const TERM_STATE_TEXT = { ok: '已接上', waiting: TERM_WAITING_NOTE, gone: '沒有接上，' + TERM_REOPEN_NOTE }

/**
 * 終端入口要怎麼呈現。base：電腦版、本機、不是內建通道、不是離線（能問的夥伴）；
 * state：'ok'（已登記）／'waiting'（暫時接不回）／'gone'（確定不在）／null（查不到）；舊版只回 true／false 也認。
 * 回 { term：上面第 2 格放「終端」,
 *      waiting：暫時接不回——第 2 格反灰、說明寫正在重新連上,
 *      note：確定不在時，附在第 2 格（前台／後台鈕）說明裡的那句，不再常駐在按鈕下方 }
 */
export function termEntry(base, state) {
  const ok = base === true
  const st = state === true ? 'ok' : state === false ? 'gone' : state
  return {
    term: ok && st === 'ok',
    waiting: ok && st === 'waiting',
    note: ok && st === 'gone' ? TERM_REOPEN_NOTE : '',
  }
}

/** 問電腦端這位夥伴（認人用夥伴代號）的終端狀態：'ok'／'waiting'／'gone'；沒有代號、問不到回 null（原因只進 console）。舊版電腦端沒有 state 指令時，退回「在不在」 */
export async function askTermService(api, partnerId) {
  if (!api || !partnerId) return null
  try {
    if (typeof api.state === 'function') {
      try {
        const r = await api.state(partnerId)
        if (r && typeof r === 'object' && ['ok', 'waiting', 'gone'].includes(r.state)) {
          if (r.reason) console.info('[ASN] 終端狀態', r.state, String(r.reason))
          return r.state
        }
      } catch (e) {
        console.info('[ASN] 查不到這位夥伴的終端狀態，改問在不在', String(e?.message ?? e))
      }
    }
    if (typeof api.available !== 'function') return null
    const r = await api.available(partnerId)
    return typeof r === 'boolean' ? (r ? 'ok' : 'gone') : null
  } catch (e) {
    console.info('[ASN] 查不到這位夥伴在不在共用終端服務裡', String(e?.message ?? e))
    return null
  }
}

/**
 * 問完終端狀態後，畫面上的狀態要改成什麼：接不回的期間偶爾一次問不到（null）不改狀態——
 * 改成 null 會讓重查計時器停掉，之後再也不會亮起來。其他情形照回答
 */
export function nextTermState(current, answer) {
  return answer === null && current === 'waiting' ? current : answer
}

const BOTTOM_SLACK = 2

/** 打開終端前記下訊息列表的捲動位置（在底部的話記「在底部」，回來時新訊息也看得到） */
export function scrollMemo(el) {
  if (!el) return null
  return { top: el.scrollTop, bottom: el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK }
}

/** 關掉終端、訊息列表回來時該捲到哪 */
export function restoreTop(memo, { scrollHeight, clientHeight }) {
  const max = Math.max(0, scrollHeight - clientHeight)
  if (!memo) return max
  return memo.bottom ? max : Math.min(Math.max(0, memo.top), max)
}

// ---- 卡在「第一次問」畫面的夥伴（#1632）----
export const STUCK_NOTES = Object.fromEntries(STUCK_SCREENS.filter(s => s.terminal).map(s => [s.code, s.terminal]))

/** 讀畫面的提醒清單裡，這位夥伴是不是卡在信任資料夾／略過權限同意：回 'trust'／'bypass_warning'，不是回 '' */
export function stuckCodeOf(notices, name) {
  if (typeof name !== 'string' || name === '') return ''
  const hit = (Array.isArray(notices) ? notices : []).find(i => i?.name === name && Object.hasOwn(STUCK_NOTES, i?.code))
  return hit ? hit.code : ''
}

/** 終端入口的前提（termEntry 的 base）：有終端畫面可用、本機可操作的夥伴；離線的不放，除非讀畫面看到它卡在第一次問的畫面 */
export function termBaseOk({ hasApi, canOffer, status, stuck }) {
  if (hasApi !== true || canOffer !== true) return false
  return status !== 'offline' || Boolean(stuck)
}

/** 大按鈕下方的小字：卡在第一次問的畫面、而且終端入口真的出現了（在共用終端服務裡）才有 */
export function stuckNote(stuck, hasTermEntry) {
  return hasTermEntry === true && Object.hasOwn(STUCK_NOTES, stuck) ? STUCK_NOTES[stuck] : ''
}
/** 卡住的夥伴多久重查一次畫面提醒（毫秒）；後端讀畫面自己是 15 秒一輪 */
export const STUCK_POLL_MS = 15_000

/**
 * 終端「暫時接不回」時多久重問一次（毫秒）：背景會自己重試接回，接回後第 2 格要自己亮起來，不用切換夥伴。
 * 單獨一個計時器、只在 waiting 時開著（變 ok／gone 就停），不併進讀畫面提醒的輪詢（那個只管離線卡住的夥伴，且停不下來）
 */
export const TERM_WAIT_POLL_MS = 10_000

/**
 * 暫時接不回時的重查計時器。`sync(on)` 在「現在是 waiting 且畫面在前面」時為 true：還沒開就開，已開就維持；
 * 為 false 就關掉。`stop()` 離開畫面時用。同一時間最多一個計時器；`setTimer`／`clearTimer` 可注入（測試用）
 */
export const TERM_REPROBE_DELAYS_MS = [0, 5_000, 15_000, 30_000]

export function createReprobe({ probe, delays = TERM_REPROBE_DELAYS_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timers = []
  const stop = () => { timers.forEach(clearTimer); timers = [] }
  const start = () => { stop(); timers = delays.map(d => setTimer(() => void probe(), d)) }
  return { start, stop, pending: () => timers.length }
}

export function createWaitPoll({ probe, intervalMs = TERM_WAIT_POLL_MS, setTimer = setInterval, clearTimer = clearInterval }) {
  let timer = null
  const stop = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  const sync = on => {
    if (!on) return stop()
    if (timer === null) timer = setTimer(() => void probe(), intervalMs)
  }
  return { sync, stop, running: () => timer !== null }
}
