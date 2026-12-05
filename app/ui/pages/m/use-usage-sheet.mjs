// 手機的用量抽屜（#2708）：按對話底部用量列任一處、或關掉用量列後從「⋯」選單的「用量」升起的同一個抽屜。
// 開關：開＝推一筆瀏覽記錄（nav.sheet === 'usage'，同看大圖、離線名單那一套），系統返回鍵／點外面／關閉鈕＝退掉那一筆。內容與按校準數字、重新起算都交給 ChatPane（它有這位夥伴的資料與進行狀態）。
// #2731：條上不放鈕，「重新起算」與「校準數字」都在抽屜裡；抽屜關掉時就地確認的狀態歸零（不把確認帶到下次打開）。
import { usageNav } from '../../lib/mobile/mobile.mjs'
import { USAGE_TEXT } from '../../lib/usage/usage-model.mjs'
import { nav, go, fourthNav, usageBar, setUsageBar, opsTransport } from './boot.mjs'

const { computed, watch } = Vue

// 重新起算只用「送給後台」那一條（android_partner_usage_since）；ChatPane 的 usageApi 拿它送出，手機沒有 usage_get／usage_recalc（那兩條只在電腦版）
const usageSinceApi = { partnerUsageSince: body => opsTransport.partnerUsageSince(body) }

export function useUsageSheet({ chatFriend, chatPaneEl }) {
  const usageOpen = computed(() => nav.sheet === 'usage')
  const usageSheetView = computed(() => chatPaneEl.value?.usageV ?? null)
  // 對話裡一對一的夥伴才有用量；群組與通知對話沒有
  const usageAvailable = computed(() => !!chatFriend.value && chatFriend.value.room !== true)
  // 關掉用量列時，「⋯」選單多一項「用量」
  const usageMenuShown = computed(() => !usageBar.value && usageAvailable.value)
  function openUsage() { if (nav.sheet || fourthNav.busy() || !usageAvailable.value) return; go(usageNav()) }
  function closeUsage() { if (nav.sheet === 'usage' && !fourthNav.busy()) history.back() }
  // 從選單點「用量」：先退掉選單那一筆記錄，等它退完再開（不留多餘的記錄）
  function pickUsage() {
    if (nav.sheet !== 'ops') return
    const stop = watch(() => nav.sheet, s => { if (s === '') { stop(); openUsage() } })
    history.back()
  }
  const recalcUsage = () => chatPaneEl.value?.usageRecalc?.()
  const sinceUsage = () => chatPaneEl.value?.usageSince?.()
  // 換了對象或用量列不可用就收起抽屜
  watch(() => chatFriend.value?.id, () => closeUsage())
  watch(usageOpen, open => { if (!open) chatPaneEl.value?.usageSinceReset?.() })   // 抽屜關了：還在等「再按一次確認」的就歸零
  return { usageOpen, usageSheetView, usageAvailable, usageMenuShown, openUsage, closeUsage, pickUsage, recalcUsage, sinceUsage, usageSinceApi, usageBar, setUsageBar, USAGE_TEXT }
}
