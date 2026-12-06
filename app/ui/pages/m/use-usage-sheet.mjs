// 手機的用量抽屜（#2708）：按對話底部用量列任一處、或關掉用量列後從「⋯」選單的「用量」升起的同一個抽屜。
// 開關：開＝推一筆瀏覽記錄（nav.sheet === 'usage'，同看大圖、離線名單那一套），系統返回鍵／點外面／關閉鈕＝退掉那一筆。內容與按校準數字、重新起算都交給 ChatPane（它有這位夥伴的資料與進行狀態）。
// #2731：條上不放鈕，「重新起算」與「校準數字」都在抽屜裡；抽屜關掉時就地確認的狀態歸零（不把確認帶到下次打開）。
// #2799：收起（已在收不連退、換對象或用量不可用時自動收、導覽忙時補收）走 lib/mobile/sheet-closer.mjs，跟「多個連結」抽屜同一套。
// nav、go、fourthNav、usageBar、opsTransport 由 m.js 傳進來（不在這裡 import boot.mjs，它一載入就連核心都建起來），單元測試才能掛真的導覽（createMobileNav）來驗返回鍵。
import { usageNav } from '../../lib/mobile/mobile.mjs'
import { createSheetCloser } from '../../lib/mobile/sheet-closer.mjs'
import { USAGE_TEXT } from '../../lib/usage/usage-model.mjs'

const { computed, watch } = Vue

export function useUsageSheet({ chatFriend, chatPaneEl, nav, go, fourthNav, usageBar, opsTransport }) {
  // 重新起算只用「送給後台」那一條（android_partner_usage_since）；ChatPane 的 usageApi 拿它送出，手機沒有 usage_get／usage_recalc（那兩條只在電腦版）
  const usageSinceApi = { partnerUsageSince: body => opsTransport.partnerUsageSince(body) }
  const usageOpen = computed(() => nav.sheet === 'usage')
  const usageSheetView = computed(() => chatPaneEl.value?.usageV ?? null)
  // 對話裡一對一的夥伴才有用量；群組與通知對話沒有
  const usageAvailable = computed(() => !!chatFriend.value && chatFriend.value.room !== true)
  // 關掉用量列時，「⋯」選單多一項「用量」
  const usageMenuShown = computed(() => !usageBar.value && usageAvailable.value)
  const closer = createSheetCloser({ sheet: 'usage', nav, fourthNav, who: () => chatFriend.value?.id, gone: () => !usageAvailable.value })
  function openUsage() { if (nav.sheet || fourthNav.busy() || !usageAvailable.value) return; go(usageNav()) }
  // 回 true＝這次真的叫了退記錄；false＝抽屜沒開著、已經在收、或導覽還在忙（不動作）
  const closeUsage = closer.close
  // 從選單點「用量」：先退掉選單那一筆記錄，等它退完再開（不留多餘的記錄）
  function pickUsage() {
    if (nav.sheet !== 'ops') return
    const stop = watch(() => nav.sheet, s => { if (s === '') { stop(); openUsage() } })
    history.back()
  }
  const recalcUsage = () => chatPaneEl.value?.usageRecalc?.()
  const sinceUsage = () => chatPaneEl.value?.usageSince?.()
  // 換了對象或用量列不可用就收起抽屜
  watch([() => chatFriend.value?.id, usageAvailable], () => closer.autoClose())
  watch(usageOpen, open => { if (!open) chatPaneEl.value?.usageSinceReset?.() })   // 抽屜關了：還在等「再按一次確認」的就歸零
  return { usageOpen, usageSheetView, usageAvailable, usageMenuShown, openUsage, closeUsage, pickUsage, recalcUsage, sinceUsage, usageSinceApi, USAGE_TEXT }
}
