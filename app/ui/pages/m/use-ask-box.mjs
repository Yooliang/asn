// 手機對話頁的選項框（asn#2439）：框本身和電腦共用（lib/notice/ask-view.mjs），這裡接手機才有的名字下那行、開終端、頂端那一條。
// 請求狀態與送出在 use-ops-requests 的 pq，這裡不查也不送。
import { plateWaiting } from '../../lib/notice/ask-box.mjs'
import { createAskView } from '../../lib/notice/ask-view.mjs'

const { computed } = Vue

export function useAskBox({ friends, chatFriend, chatPaneEl, chatPlate, headTerm, openChat, askBeforeLeave, pq, pqBar, pqQuietId, pqWaiting, permView, permHold, permOn }) {
  const { askBox, askBody, handOf } = createAskView({
    friend: () => chatFriend.value, friends: () => friends.value, session: { pq, pqQuietId, pqWaiting, permView, permHold, permOn },
    canOpen: () => !!headTerm.value, scroll: () => chatPaneEl.value?.scrollDown?.(),
  })
  const askPlate = computed(() => plateWaiting(chatPlate.value, askBox.value?.headLine))
  const openAskTerm = () => { chatPaneEl.value?.showTerm?.() }
  // 頂端那一條：進那位的對話（畫面上還有沒抄下來的金鑰時照舊先問）；認不出是哪位的那一條點了沒有動作
  const openAskBar = () => { const b = pqBar.value; if (b?.friendId) askBeforeLeave(null, () => openChat(b.friendId)) }
  return { askBox, askBody, askPlate, openAskTerm, openAskBar, handOf }
}
